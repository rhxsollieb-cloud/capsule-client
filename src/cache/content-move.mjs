import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { withClientDatabase } from "../storage/database.mjs";
import { budget, diskSpace } from "./content-budget.mjs";
import { fingerprint } from "./content-hot.mjs";
import { cacheFiles, directoryStamp, invalidCache, ownerFile } from "./content-location.mjs";
import { matchesContentTag } from "./content-store.mjs";
import { withCacheLock } from "./lock.mjs";

function within(base, path) {
  const part = relative(base, path);
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

async function directoryPlan(cache, policy, destination) {
  const home = await realpath(cache.config.home);
  const source = policy.location ?? await realpath(cache.root);
  let target, spaceAt, initialize = false;
  if (destination === null) {
    target = await realpath(cache.root);
    spaceAt = target;
  } else {
    if (typeof destination !== "string" || !isAbsolute(destination) || destination.includes("\0") ||
        /^[/\\]{2}/u.test(destination) || resolve(destination) === dirname(resolve(destination)))
      throw new Error("请指定本机磁盘上的绝对目录，不能使用磁盘根目录");
    const path = resolve(destination);
    const parent = await realpath(dirname(path));
    target = join(parent, basename(path));
    if (within(home, target) || within(target, home) || within(source, target) || within(target, source))
      throw new Error("请在客户端数据目录和当前缓存目录以外选择独立的空目录");
    const existing = await lstat(target).catch(error => { if (error.code !== "ENOENT") throw error; });
    spaceAt = existing ? target : parent;
    if (existing) {
      directoryStamp(target);
      target = await realpath(target);
    }
    initialize = !existing || !(await readdir(target)).length;
    if (!initialize) {
      const names = await readdir(target);
      if (names.length !== 2 || !names.includes(ownerFile) || !names.includes("files"))
        throw new Error("目标目录非空，请选择新的专用缓存目录");
      cacheFiles(cache.root, { ...policy, location: target });
    }
  }
  if (target === source) throw new Error("已经在使用此缓存位置");
  if (!initialize && (await readdir(join(target, "files"))).length)
    throw new Error("目标缓存目录含有文件，已保留并停止迁移");
  const { freeBytes, reserveBytes } = diskSpace(spaceAt);
  if (freeBytes < policy.used_bytes + reserveBytes) throw new Error("目标磁盘空间不足，原缓存位置保持不变");
  return { target, location: destination === null ? null : target, initialize, freeBytes };
}

async function verifiedBytes(path, row) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.size !== BigInt(row.size)) throw invalidCache();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = Buffer.alloc(row.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) throw invalidCache();
      offset += bytesRead;
    }
    if (fingerprint(await handle.stat({ bigint: true })) !== fingerprint(before) ||
        createHash("sha256").update(bytes).digest("hex") !== row.sha256 || !matchesContentTag(bytes, row.etag))
      throw new Error("缓存原件校验失败，未切换目录");
    return { bytes, stamp: fingerprint(before) };
  } finally { await handle.close(); }
}

async function removeVerified(files, copies, side, target) {
  let retained = 0;
  for (const [file, stamps] of copies) {
    try {
      if (target && fingerprint(await lstat(join(target, file), { bigint: true })) !== stamps.target) {
        retained++;
        continue;
      }
      const path = join(files, file);
      if (fingerprint(await lstat(path, { bigint: true })) !== stamps[side]) { retained++; continue; }
      await unlink(path);
    } catch (error) { if (target || error.code !== "ENOENT") retained++; }
  }
  return retained;
}

async function copyVerified(source, destination, row, copies) {
  const original = await verifiedBytes(source, row);
  const handle = await open(destination, "wx", 0o600);
  try {
    await handle.writeFile(original.bytes);
    await handle.sync();
  } finally {
    try {
      copies.set(row.file, { source: original.stamp, target: fingerprint(await handle.stat({ bigint: true })) });
    } finally { await handle.close(); }
  }
  // Windows can finalize write timestamps only when the writer closes.
  copies.get(row.file).target = (await verifiedBytes(destination, row)).stamp;
}

// Caller holds the original index lock. The location never changes until every
// registered file has been read back. Other clients can still stream originals.
export async function moveContent(cache, policy, destination, dryRun) {
  const plan = await directoryPlan(cache, policy, destination);
  const summary = { destination: plan.target, destinationFreeBytes: plan.freeBytes,
    moveBytes: policy.used_bytes, moveEntries: policy.entries };
  if (dryRun) return summary;
  return withCacheLock(cache.moving, async () => {
    if (plan.initialize) {
      await mkdir(plan.target, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
      directoryStamp(plan.target);
      if ((await readdir(plan.target)).length) throw new Error("目标目录发生变化，请重新选择");
      await writeFile(join(plan.target, ownerFile), policy.owner, { flag: "wx", mode: 0o600, flush: true });
      await mkdir(join(plan.target, "files"), { mode: 0o700 });
    }
    const targetPolicy = { ...policy, location: plan.location };
    const target = cacheFiles(cache.root, targetPolicy);
    const source = cache.files;
    const copies = new Map();
    const database = operation => withClientDatabase(cache.config.home, operation);
    try {
      let cursor = "";
      for (;;) {
        const rows = await database(db => db.prepare(
          "SELECT * FROM content_cache WHERE cache_key>? ORDER BY cache_key LIMIT 128").all(cursor));
        if (!rows.length) break;
        for (const row of rows) {
          await copyVerified(cache.path(row), join(target, row.file), row, copies);
          cursor = row.cache_key;
        }
      }
      for (const [file, stamps] of copies) {
        if (fingerprint(await lstat(join(target, file), { bigint: true })) !== stamps.target)
          throw new Error("迁移目标已变化，未切换位置");
      }
      await database(db => {
        if (budget(db).revision !== policy.revision || copies.size !== policy.entries ||
            cacheFiles(cache.root, targetPolicy) !== target || cacheFiles(cache.root, policy) !== source)
          throw new Error("缓存状态已变化，未切换位置");
        db.prepare("UPDATE content_budget SET location=?,stamp=?,revision=revision+1")
          .run(plan.location, directoryStamp(target));
      });
    } catch (error) {
      const retained = await removeVerified(target, copies, "target");
      if (retained) error.message += "，目标目录保留了 " + retained + " 个无法确认的文件";
      throw error;
    }
    cache.hot.clear();
    const retained = await removeVerified(source, copies, "source", target);
    return { ...summary, retained };
  });
}
