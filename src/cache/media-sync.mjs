import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { entryPath, regularEntry } from "../system/paths.mjs";
import { ContentCache, transferTimeout } from "./content-store.mjs";
import { withTaggedStream } from "./content-stream.mjs";
import { git } from "../system/process.mjs";

const prefix = "\0capsule-media-v1 ";
const pattern = /^\0capsule-media-v1 ([a-f0-9]{64}) ([a-f0-9]{40}(?:[a-f0-9]{24})?) ([1-9][0-9]*)\n$/u;
const dirty = () => new Error("本地原件目录含未提交改动或不安全的条目，请先保留改动后再同步");
const blobHash = (file) => createHash(file.oid.length === 40 ? "sha1" : "sha256").update(`blob ${file.size}\0`);

export const mediaRef = (commit) => `refs/capsule-media/${commit}`;

export async function isMediaCommit(repository, commit) {
  const ref = await git(["for-each-ref", "--format=%(objectname)", mediaRef(commit)], repository);
  if (ref && ref !== commit) throw new Error("本地媒体引用与缓存版本不符");
  return Boolean(ref);
}

// A pending Skill run can still need the selected commit after another sync has advanced HEAD.
export function originalsPath(directory, kind, commit) {
  if (kind !== "code") return join(directory, "originals");
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(commit)) throw dirty();
  return join(directory, "originals-" + commit);
}

export async function committedFiles(repository, commit) {
  const files = new Map();
  const listing = await git(["ls-tree", "-rlz", "--full-tree", commit], repository);
  for (const row of listing.split("\0").filter(Boolean)) {
    const match = /^(100644|100755) blob ([a-f0-9]+) +([0-9]+)\t(.+)$/u.exec(row);
    if (!match) throw new Error("媒体版本包含不支持的 Git 条目");
    const path = entryPath(match[4]);
    if (path.split("/").some((part) => part.toLowerCase() === ".git")) throw dirty();
    files.set(path, { oid: match[2], size: Number(match[3]), executable: match[1] === "100755" });
  }
  return files;
}

// Keep potential originals before checkout replaces them with small pointers. These copies are never
// published until their size, blob id and SHA-256 have been checked against the new commit.
export async function stageLegacyCandidates(repository, previous, commit, temporary) {
  const next = await committedFiles(repository, commit);
  const candidates = new Map();
  for (const [path, old] of await committedFiles(repository, previous)) {
    const target = next.get(path);
    if (!target || !old.size || target.oid === old.oid || target.executable !== old.executable ||
        target.size < prefix.length + 64 + 40 + 4 || target.size > 180) continue;
    const source = await regularEntry(repository, path);
    const candidate = join(temporary, "candidate-" + candidates.size);
    await copyFile(source, candidate, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    candidates.set(path, { ...old, candidate });
  }
  return candidates;
}

// Decode only commits negotiated as media bundles. Identical bytes in a legacy bundle are ordinary files.
export async function checkoutFiles(repository, commit) {
  const files = await committedFiles(repository, commit);
  for (const [path, file] of files) {
    if (file.size <= 180) {
      const local = await regularEntry(repository, path);
      if ((await lstat(local)).size !== file.size) throw dirty();
      const bytes = await readFile(local);
      if (blobHash(file).update(bytes).digest("hex") !== file.oid) throw dirty();
      const text = bytes.toString("latin1");
      if (text.startsWith(prefix)) {
        const ref = pattern.exec(text);
        if (!ref || !Number.isSafeInteger(Number(ref[3]))) throw new Error("媒体引用的哈希或大小无效");
        Object.assign(file, { sha256: ref[1], oid: ref[2], size: Number(ref[3]) });
      }
    }
  }
  // A capsule can have cloud media in its history after the last asset is removed from HEAD.
  return files;
}

export async function verifyBytes(path, file) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size !== file.size) return false;
  const gitHash = blobHash(file);
  const sha = file.sha256 && createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    gitHash.update(chunk);
    sha?.update(chunk);
  }
  return gitHash.digest("hex") === file.oid && (!sha || sha.digest("hex") === file.sha256);
}

async function downloadMedia(api, capsule, path, file, destination) {
  const url = api.path(capsule.name, "content", { entry: path });
  const tag = '"' + file.oid + '"';
  const cache = new ContentCache(api.outer?.config ?? api.config);
  const identity = cache.identity(capsule.name, path, api.scope);
  async function load() {
    const response = await api.response(url, {
      headers: { "If-Match": tag }, signal: AbortSignal.timeout(transferTimeout),
    });
    if (response.status !== 200 || response.headers.get("ETag") !== tag ||
        response.headers.get("X-Capsule-Commit") !== capsule.commit ||
        response.headers.get("Content-Length") !== String(file.size)) {
      await response.body?.cancel();
      throw new Error("媒体原件的版本或大小已变化，请重新同步");
    }
    return response;
  }
  // The exact, authorized Git tree supplies both digests. A checkout is
  // always an independent file, even when a Skill already fetched the media.
  try {
    await withTaggedStream(cache, identity, {
      etag: tag, sha256: file.sha256, size: file.size, commit: capsule.commit,
      mode: file.executable ? 0o755 : 0o644, scope: api.scope, load,
    }, (_, { copyTo }) => copyTo(destination));
  } catch (error) {
    if (error.code === "CONTENT_INTEGRITY") throw new Error("同步原件与提交中的哈希或大小不一致", { cause: error });
    throw error;
  }
}

async function inventory(root) {
  const files = new Map();
  async function visit(directory) {
    for (const name of (await readdir(join(root, directory))).sort()) {
      const path = directory ? directory + "/" + name : name;
      const info = await lstat(join(root, path), { bigint: true });
      if (info.isDirectory()) {
        const count = files.size;
        await visit(path);
        if (files.size === count) throw dirty();
      } else if (info.isFile() && info.nlink === 1n) {
        if (files.has(path.normalize("NFC"))) throw dirty();
        files.set(path.normalize("NFC"), [info.ino, info.size, info.ctimeNs, info.mode].join(":"));
      } else throw dirty();
    }
  }
  if (!(await lstat(root)).isDirectory()) throw dirty();
  await visit("");
  return files;
}

// The repository remains byte-identical to Git. Its sibling contains a usable checkout with the real originals.
export async function inspectOriginals(root, repository, previous) {
  const files = await checkoutFiles(repository, previous);
  const stamps = await inventory(root);
  if (stamps.size !== files.size) throw dirty();
  for (const [path, file] of files) {
    const destination = await regularEntry(root, path);
    if (!stamps.has(path.normalize("NFC")) || !await verifyBytes(destination, file)) throw dirty();
    if (process.platform !== "win32" && Boolean((await lstat(destination)).mode & 0o100) !== file.executable)
      throw dirty();
  }
  return { root, files, stamps };
}

export async function stageOriginals(api, capsule, repository, temporary, prior, legacy) {
  const root = join(temporary, "originals");
  await mkdir(root);
  for (const [path, file] of await checkoutFiles(repository, capsule.commit)) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    const old = prior?.files.get(path);
    const cached = legacy?.get(path);
    if (file.sha256 && cached?.oid === file.oid && cached.size === file.size) {
      await rename(cached.candidate, destination);
    } else if (file.sha256 && (old?.sha256 !== file.sha256 || old.executable !== file.executable)) {
      await downloadMedia(api, capsule, path, file, destination);
    } else {
      const source = await regularEntry(file.sha256 ? prior.root : repository, path);
      await copyFile(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    }
    if (!await verifyBytes(destination, file)) throw new Error("同步原件与提交中的哈希或大小不一致");
  }
  return root;
}

export async function publishOriginals(root, temporary, prior, staged, save) {
  const before = join(temporary, "originals-before");
  if (prior) await rename(prior.root, before);
  let moved = false;
  try {
    if (prior) {
      // Recheck after moving aside. A user may have edited the old checkout during a long download.
      const current = await inventory(before);
      if (current.size !== prior.stamps.size || [...current].some(([key, value]) => prior.stamps.get(key) !== value))
        throw dirty();
    }
    if (staged) { await rename(staged, root); moved = true; }
    await save();
  } catch (error) {
    if (error.cachePublished) throw error;
    try {
      if (moved) await rename(root, staged);
      if (prior) await rename(before, prior.root);
    } catch (recovery) {
      throw Object.assign(new AggregateError([error, recovery],
        `原件同步及恢复失败，已保留现场 ${temporary}：${error.message}；${recovery.message}`), { keepTemporary: true });
    }
    throw error;
  }
}
