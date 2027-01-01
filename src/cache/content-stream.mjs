import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream, lstatSync, openAsBlob } from "node:fs";
import { lstat, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { diskSpace } from "./content-budget.mjs";
import { fingerprint } from "./content-hot.mjs";
import { invalidCache } from "./content-location.mjs";
import { derivedEntry, matchesContentTag, strongContentTag } from "./content-store.mjs";
import { matchesSource } from "./preview-sources.mjs";
import { workingCopy } from "./working-copy.mjs";
import { boundedBytes } from "./content-bytes.mjs";

const integrity = () => Object.assign(new Error("缓存原件校验失败，长度、摘要或 Git ETag 不符"),
  { status: 502, code: "CONTENT_INTEGRITY" });
const hash = value => createHash("sha256").update(value).digest("hex");

function stamp(info, size) {
  if (!info.isFile() || info.nlink !== 1n) throw invalidCache();
  if (info.size !== BigInt(size)) throw integrity();
  return fingerprint(info);
}

// Verify a staged or migrated file without buffering the whole original. The
// destination is optional, so migration can verify and copy in one pass.
export async function verifyStoredFile(path, { size, sha256, etag }, { signal, destination } = {}) {
  const before = stamp(await lstat(path, { bigint: true }), size);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const digest = createHash("sha256");
    const blob = createHash(etag.length === 42 ? "sha1" : "sha256").update(`blob ${size}\0`);
    const buffer = Buffer.alloc(Math.min(size, 256 * 1024));
    for (let offset = 0; offset < size;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
      if (!bytesRead) throw integrity();
      const chunk = buffer.subarray(0, bytesRead);
      digest.update(chunk);
      blob.update(chunk);
      if (destination) await destination.writeFile(chunk);
      offset += bytesRead;
    }
    if (stamp(await file.stat({ bigint: true }), size) !== before ||
        digest.digest("hex") !== sha256 || '"' + blob.digest("hex") + '"' !== etag) throw integrity();
    return before;
  } finally { await file.close(); }
}

function fileStamp(path, size) {
  return stamp(lstatSync(path, { bigint: true }), size);
}

// An in-place change, replacement or cache move requires a fresh verification.
// The binding is disposable and never grants access to an original.
function verified(db, identity, meta, fileId, save = false) {
  if (!save && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='content_stream_checks'").get()) return false;
  if (save) db.exec(`CREATE TABLE IF NOT EXISTS content_stream_checks(cache_key TEXT PRIMARY KEY, binding TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS content_stream_delete AFTER DELETE ON content_cache BEGIN
      DELETE FROM content_stream_checks WHERE cache_key=OLD.cache_key;
    END;`);
  const value = hash(JSON.stringify([identity.key, meta.sha256, meta.etag, fileId]));
  if (save) return db.prepare("INSERT OR REPLACE INTO content_stream_checks VALUES (?,?)").run(identity.key, value);
  return db.prepare("SELECT binding FROM content_stream_checks WHERE cache_key=?").get(identity.key)?.binding === value;
}

async function cached(cache, identity, { sha256, etag, signal, previewCommit, minimum = 0 }) {
  const record = await cache.index(db => {
    const row = cache.lookup(db, identity, { etag, sha256 });
    if (!row || row.size < minimum || (etag && row.etag !== etag) || (sha256 && row.sha256 !== sha256)) return;
    if (row.name !== identity.name || row.entry !== identity.entry || row.server_url !== cache.config.serverUrl) throw invalidCache();
    if (row.size <= Math.min(cache.hot.maxEntrySize, cache.limits.fileBytes)) return { small: true, sha256: row.sha256 };
    const path = cache.path(row);
    const id = fileStamp(path, row.size);
    const stored = { key: row.cache_key };
    cache.touch(db, stored);
    return { path, id, row, checked: verified(db, stored, row, id),
      bound: Boolean(previewCommit && matchesSource(db, row, previewCommit, identity.key)) };
  }, { signal });
  if (!record) return;
  if (record.small) return cache.read(identity, cache.hot.maxEntrySize, { sha256: record.sha256, signal });
  const { path, id, row, checked } = record;
  if (!checked) {
    if (await verifyStoredFile(path, row, { signal }) !== id) throw integrity();
    await cache.index(db => {
      if (cache.files === dirname(path) && fileStamp(path, row.size) === id)
        verified(db, { key: row.cache_key }, row, id, true);
    }, { signal });
  }
  return { path, id, size: row.size, etag: row.etag, verified: record.bound };
}

// A range must not wait for a cold full download or evict another writer.
export async function rangeCandidate(cache, identity, options) {
  try { return await cached(cache, identity, options); }
  catch (error) {
    if (!["ENOENT", "CONTENT_INTEGRITY"].includes(error.code)) throw error;
  }
}

// The caller owns the requested entry lock. Only a server-authorized tag
// permits looking up a different filename in the same library.
export async function storedOriginal(cache, identity, options) {
  const { signal, etag, scope } = options;
  try {
    const local = await cached(cache, identity, options);
    if (local) return local;
  } catch (error) {
    if (!["ENOENT", "CONTENT_INTEGRITY"].includes(error.code)) throw error;
    await cache.discard(identity, { signal });
  }
  if (!strongContentTag(etag)) return;
  const candidate = await cache.index(db => {
    for (const row of db.prepare("SELECT cache_key,name,entry FROM content_cache WHERE server_url=? AND etag=?")
      .iterate(cache.config.serverUrl, etag)) {
      if (row.cache_key === identity.key || row.entry === derivedEntry) continue;
      const other = cache.identity(row.name, row.entry || undefined, scope);
      if (other.key === row.cache_key || (other.scope && cache.legacyKeys(db, other).has(row.cache_key))) return other;
    }
  }, { signal });
  if (!candidate) return;
  try { return await cached(cache, candidate, options); }
  catch (error) {
    // An alias can be replaced under its own lock. Never discard it here.
    if (!["ENOENT", "CONTENT_INTEGRITY"].includes(error.code)) throw error;
  }
}

async function stage(cache, identity, response, meta, signal, cleanup, optional = false) {
  const { size } = meta;
  const files = await cache.index(db => {
    const { freeBytes, reserveBytes } = diskSpace(cache.files);
    if (size <= cache.capacity(db) && size + reserveBytes <= freeBytes) return cache.files;
  }, { signal });
  if (!files && optional) return;
  // Keep active downloads outside files/, where index recovery removes orphans.
  const folder = await mkdtemp(join(files ? dirname(files) : tmpdir(), ".capsule-stream-"));
  cleanup.folder = folder;
  const path = join(folder, "original");
  const digest = meta.sha256 === undefined ? createHash("sha256") : null;
  const git = meta.algorithm ? createHash(meta.algorithm).update("blob " + size + "\0") : null;
  let received = 0;
  await pipeline(Readable.fromWeb(response.body, { signal }), async function* (source) {
    for await (const chunk of source) {
      received += chunk.byteLength;
      if (received > size) throw integrity();
      digest?.update(chunk);
      git?.update(chunk);
      yield chunk;
    }
  }, createWriteStream(path, { flags: "wx", mode: 0o600, flush: true }), { signal });
  if (received !== size) throw integrity();
  if (git) meta.etag = '"' + git.digest("hex") + '"';
  if (digest) meta.sha256 = digest.digest("hex");
  const id = await verifyStoredFile(path, meta, { signal });
  signal?.throwIfAborted();
  if (files) {
    const installed = await cache.index(db => {
      if (cache.files !== files) return;
      const { freeBytes, reserveBytes } = diskSpace(files);
      if (freeBytes < reserveBytes) return;
      if (fileStamp(path, size) !== id) throw integrity();
      if (!cache.install(db, identity, path, meta)) return;
      const target = join(files, identity.file);
      const stamp = fileStamp(target, size);
      verified(db, identity, meta, stamp, true);
      return { path: target, id: stamp };
    }, { signal });
    if (installed) return { ...meta, ...installed };
  }
  return { ...meta, path, id, retained: false };
}

export async function seedLargeFile(cache, identity, blob, algorithm, signal) {
  const cleanup = {};
  try {
    await stage(cache, identity, new Response(blob), { size: blob.size, algorithm }, signal, cleanup, true);
  } finally {
    if (cleanup.folder) await rm(cleanup.folder, { recursive: true, force: true });
  }
}

export async function storedBody(local) {
  if (local.bytes) return local.bytes;
  const blob = await openAsBlob(local.path);
  if (fileStamp(local.path, local.size) !== local.id) throw integrity();
  return blob;
}

// Ordinary downloads already have an authorized response. Reuse the same
// verifier and on-disk format without starting a second request.
export async function retainResponse(cache, identity, response, meta, signal) {
  const cleanup = {};
  try {
    const local = await stage(cache, identity, response, meta, signal, cleanup, true);
    if (!local) return;
    if (local.retained !== false) return { body: await storedBody(local), cached: true };
    // A cache move or quota change raced the transfer. Deliver the verified
    // temporary file once, including cleanup on consumer cancellation.
    const folder = cleanup.folder;
    const stream = createReadStream(local.path, { signal });
    stream.once("close", () => rm(folder, { recursive: true, force: true }).catch(() => {}));
    cleanup.folder = undefined;
    return { body: Readable.toWeb(stream), cached: false };
  } catch (error) {
    if (!response.bodyUsed) await response.body?.cancel();
    throw error;
  } finally {
    if (cleanup.folder) await rm(cleanup.folder, { recursive: true, force: true });
  }
}

async function download(cache, identity, { load, sha256, signal, commit, etag: expectedTag, size: expectedSize }, cleanup) {
  signal?.throwIfAborted();
  const response = await load();
  try {
    signal?.throwIfAborted();
    const etag = response.headers.get("ETag"), length = response.headers.get("Content-Length");
    const size = Number(length);
    if (response.status !== 200 || !response.body || !strongContentTag(etag) || (expectedTag && etag !== expectedTag) ||
        !/^\d+$/.test(length) || !Number.isSafeInteger(size) || (expectedSize !== undefined && size !== expectedSize)) throw integrity();
    if (size > (cache.limits.streamBytes ?? cache.limits.fileBytes))
      throw Object.assign(new Error("原件超过本机流式缓存上限"), { status: 413, code: "CONTENT_TOO_LARGE" });
    if (size > cache.hot.maxEntrySize)
      return await stage(cache, identity, response, { etag, sha256, size, commit }, signal, cleanup);
    const bytes = await boundedBytes(response, size, signal);
    if (bytes.length !== size || (sha256 && hash(bytes) !== sha256) || !matchesContentTag(bytes, etag)) throw integrity();
    const retained = await cache.publish(identity, bytes, etag, { signal, commit });
    return { bytes, etag, retained };
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
  }
}

// Caller supplies the authorized original digest. Neither a hit nor a local
// import creates a server commit binding unless the caller verified that commit.
export async function withCachedStream(cache, identity, { sha256, signal, commit, load }, consume) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw invalidCache();
  return useStream(cache, identity, { sha256, signal, commit, load }, consume);
}

// For a mutable filename, the server must reauthorize the exact Git blob
// before each use. The tag is obtained from HEAD, never from a Skill's input.
export async function withTaggedStream(cache, identity, options, consume) {
  if (!strongContentTag(options.etag) || !options.commit) throw invalidCache();
  return useStream(cache, identity, options, consume);
}

async function useStream(cache, identity, options, consume) {
  const { sha256, etag, signal, commit } = options;
  signal?.throwIfAborted();
  const cleanup = {};
  function inspectStream(db, path, row) {
    try {
      const id = fileStamp(path, row.size);
      if (verified(db, { key: row.cache_key }, row, id)) return { path, id, size: row.size, etag: row.etag };
    } catch (error) {
      if (error.code !== "CONTENT_INTEGRITY") throw error;
    }
  }
  try {
    const local = await cache.hotPreview(identity, { sha256, etag, signal, inspectStream }) ?? await cache.entry(identity, async () => {
      const hit = await storedOriginal(cache, identity, options);
      if (hit) return hit;
      return download(cache, identity, options, cleanup);
    }, { signal, onWait: options.onWait });
    signal?.throwIfAborted();
    if (etag && local.etag !== etag) throw integrity();
    const size = local.bytes?.length ?? local.size;
    if (options.size !== undefined && options.size !== size) throw integrity();
    let body = await storedBody(local);
    if (!local.bytes) {
      body = body.stream();
      if (signal) body = body.pipeThrough(new TransformStream(), { signal });
    }
    const response = new Response(body, { headers: {
      "Content-Length": String(size), ETag: local.etag, "Content-Type": "application/octet-stream",
      ...(commit ? { "X-Capsule-Commit": commit } : {}),
    } });
    let active = true;
    const copyTo = destination => {
      if (!active) throw new Error("原件回调已结束");
      return workingCopy(local, destination, () => {
        if (fileStamp(local.path, size) !== local.id) throw integrity();
      }, signal, options.mode);
    };
    try { return await consume(response, { retained: local.retained !== false, copyTo }); }
    finally {
      active = false;
      if (!response.body.locked) await response.body.cancel().catch(() => {});
    }
  } finally {
    if (cleanup.folder) await rm(cleanup.folder, { recursive: true, force: true });
  }
}
