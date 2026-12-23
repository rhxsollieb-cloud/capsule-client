import { createHash } from "node:crypto";
import { constants, createWriteStream, lstatSync, openAsBlob } from "node:fs";
import { lstat, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { diskSpace } from "./content-budget.mjs";
import { fingerprint } from "./content-hot.mjs";
import { invalidCache } from "./content-location.mjs";
import { matchesContentTag, strongContentTag } from "./content-store.mjs";
import { boundedBytes } from "./content.mjs";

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

async function cached(cache, identity, sha256, signal) {
  const record = await cache.index(db => {
    const row = db.prepare("SELECT * FROM content_cache WHERE cache_key=?").get(identity.key);
    if (!row || row.sha256 !== sha256) return;
    if (row.name !== identity.name || row.entry !== identity.entry || row.server_url !== cache.config.serverUrl) throw invalidCache();
    if (row.size <= cache.hot.maxEntrySize) return { small: true };
    const path = cache.path(row);
    const id = fileStamp(path, row.size);
    cache.touch(db, identity);
    return { path, id, row, checked: verified(db, identity, row, id) };
  }, { signal });
  if (!record) return;
  if (record.small) return cache.read(identity, cache.hot.maxEntrySize, { sha256, signal });
  const { path, id, row, checked } = record;
  if (!checked) {
    if (await verifyStoredFile(path, row, { signal }) !== id) throw integrity();
    await cache.index(db => {
      if (cache.files === dirname(path) && fileStamp(path, row.size) === id)
        verified(db, identity, row, id, true);
    }, { signal });
  }
  return { path, id, size: row.size, etag: row.etag };
}

async function stage(cache, identity, response, meta, signal, cleanup) {
  const { size } = meta;
  const files = await cache.index(db => {
    const { freeBytes, reserveBytes } = diskSpace(cache.files);
    if (size <= cache.capacity(db) && size + reserveBytes <= freeBytes) return cache.files;
  }, { signal });
  // Keep active downloads outside files/, where index recovery removes orphans.
  const folder = await mkdtemp(join(files ? dirname(files) : tmpdir(), ".capsule-stream-"));
  cleanup.folder = folder;
  const path = join(folder, "original");
  let received = 0;
  await pipeline(Readable.fromWeb(response.body, { signal }), async function* (source) {
    for await (const chunk of source) {
      received += chunk.byteLength;
      if (received > size) throw integrity();
      yield chunk;
    }
  }, createWriteStream(path, { flags: "wx", mode: 0o600, flush: true }), { signal });
  if (received !== size) throw integrity();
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
  return { ...meta, path, id };
}

async function download(cache, identity, { load, sha256, signal, commit }, cleanup) {
  signal?.throwIfAborted();
  const response = await load();
  try {
    signal?.throwIfAborted();
    const etag = response.headers.get("ETag"), length = response.headers.get("Content-Length");
    const size = Number(length);
    if (response.status !== 200 || !response.body || !strongContentTag(etag) ||
        !/^\d+$/.test(length) || !Number.isSafeInteger(size)) throw integrity();
    if (size > (cache.limits.streamBytes ?? cache.limits.fileBytes))
      throw Object.assign(new Error("原件超过本机流式缓存上限"), { status: 413, code: "CONTENT_TOO_LARGE" });
    if (size > cache.hot.maxEntrySize)
      return await stage(cache, identity, response, { etag, sha256, size, commit }, signal, cleanup);
    const bytes = await boundedBytes(response, size, signal);
    if (bytes.length !== size || hash(bytes) !== sha256 || !matchesContentTag(bytes, etag)) throw integrity();
    await cache.publish(identity, bytes, etag, { signal, commit });
    return { bytes, etag };
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
  }
}

// Caller supplies the authorized original digest. Neither a hit nor a local
// import creates a server commit binding unless the caller verified that commit.
export async function withCachedStream(cache, identity, { sha256, signal, commit, load }, consume) {
  signal?.throwIfAborted();
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw invalidCache();
  const cleanup = {};
  function inspectStream(db, path, row) {
    try {
      const id = fileStamp(path, row.size);
      if (verified(db, identity, row, id)) return { path, id, size: row.size, etag: row.etag };
    } catch (error) {
      if (error.code !== "CONTENT_INTEGRITY") throw error;
    }
  }
  try {
    const local = await cache.hotPreview(identity, { sha256, signal, inspectStream }) ?? await cache.entry(identity, async () => {
      try {
        const hit = await cached(cache, identity, sha256, signal);
        if (hit) return hit;
      } catch (error) {
        if (!["ENOENT", "CONTENT_INTEGRITY"].includes(error.code)) throw error;
        await cache.discard(identity, { signal });
      }
      return download(cache, identity, { sha256, signal, commit, load }, cleanup);
    }, { signal });
    signal?.throwIfAborted();
    const size = local.bytes?.length ?? local.size;
    let body = local.bytes;
    if (!body) {
      const blob = await openAsBlob(local.path);
      if (fileStamp(local.path, size) !== local.id) throw integrity();
      body = blob.stream();
      if (signal) body = body.pipeThrough(new TransformStream(), { signal });
    }
    const response = new Response(body, { headers: {
      "Content-Length": String(size), ETag: local.etag, "Content-Type": "application/octet-stream",
      ...(commit ? { "X-Capsule-Commit": commit } : {}),
    } });
    try { return await consume(response); }
    finally { if (!response.body.locked) await response.body.cancel().catch(() => {}); }
  } finally {
    if (cleanup.folder) await rm(cleanup.folder, { recursive: true, force: true });
  }
}
