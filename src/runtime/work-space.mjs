import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { withClientDatabase } from "../storage/database.mjs";
import { withCacheLock } from "../cache/lock.mjs";
import { cacheDirectory } from "../cache/sync.mjs";
import { committedFiles, verifyBytes } from "../cache/media-sync.mjs";
import { diskSpace } from "../cache/content-budget.mjs";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const stamp = s => [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs, s.mode, s.nlink].join("/");
const stat = path => lstat(path, { bigint: true });
const unsafe = () => new Error("工作副本已变化或无法确认，已停止回收");

async function directory(path) {
  const info = await stat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw unsafe();
  return info;
}

function runRoot(home, row) {
  if (!uuid.test(row.id) || row.directory !== join(home, "runs", row.id) ||
      !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(row.commit_id)) throw unsafe();
  return row.directory;
}

async function matches(path, info, file) {
  if (!file || !info.isFile() || info.nlink !== 1n || BigInt(file.size) !== info.size ||
      (process.platform !== "win32" && Boolean(info.mode & 0o100n) !== file.executable)) return false;
  if (file.sha256 || file.size > 1024 * 1024) return verifyBytes(path, file);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (stamp(await handle.stat({ bigint: true })) !== stamp(info)) return false;
    const hash = createHash(file.oid.length === 40 ? "sha1" : "sha256");
    return hash.update("blob " + file.size + "\0").update(await handle.readFile()).digest("hex") === file.oid;
  } finally { await handle.close(); }
}

// Verify the whole tree, including ignored files and empty directories. A
// mismatch protects the entire run, even if only one output was added.
async function inspect(home, row, files) {
  const root = runRoot(home, row);
  await directory(join(home, "runs"));
  await directory(root);
  const work = join(root, "work"), seen = new Set(), dirs = [], items = [];
  const digest = createHash("sha256").update(row.id).update(row.commit_id);
  let bytes = 0;
  async function visit(path, prefix) {
    const info = await directory(path);
    const names = (await readdir(path)).sort();
    if (!names.length) throw unsafe();
    for (const name of names) {
      const child = join(path, name), key = prefix + name;
      const meta = await stat(child);
      if (meta.isDirectory()) { await visit(child, key + "/"); continue; }
      if (seen.has(key) || !await matches(child, meta, files.get(key))) throw unsafe();
      seen.add(key);
      items.push([child, stamp(meta)]);
      bytes += Number(meta.size);
      digest.update(JSON.stringify([key, stamp(meta)]));
    }
    dirs.push([path, info]);
    digest.update(JSON.stringify([prefix, stamp(info)]));
  }
  await visit(work, "");
  if (seen.size !== files.size) throw unsafe();
  return { root, items, dirs, bytes, proof: digest.digest("hex") };
}

async function retire(home, copy) {
  await directory(join(home, "runs"));
  await directory(copy.root);
  for (const [path, info] of copy.dirs) if (stamp(await directory(path)) !== stamp(info)) throw unsafe();
  for (const [path, identity] of copy.items) if (stamp(await stat(path)) !== identity) throw unsafe();
  // Only individual verified inputs may be unlinked. Never recursively delete
  // this directory, a concurrently added output must survive.
  for (const [path, identity] of copy.items) {
    if (stamp(await stat(path)) !== identity) throw unsafe();
    await unlink(path);
  }
  for (const [path, before] of copy.dirs) {
    const now = await directory(path);
    if (before.dev !== now.dev || before.ino !== now.ino) throw unsafe();
    await rmdir(path);
  }
}

const lock = home => join(home, "run-space.lock");

// Only retire a previous successful run that opted into this policy at
// creation. Legacy runs, failures and runs with local output remain intact.
export async function retirePrevious(home, result, files) {
  const previous = await withClientDatabase(home, db => db.prepare(
    "SELECT id,directory,commit_id,record_json FROM runs WHERE name=? AND commit_id=? AND exit_code=0 ORDER BY rowid DESC LIMIT 1"
  ).get(result.name, result.commit));
  if (!previous) return;
  const record = JSON.parse(previous.record_json);
  if (record.workPolicy !== "verified-copy-v1" || record.logError) return;
  await withCacheLock(lock(home), async () => {
    let copy;
    try { copy = await inspect(home, previous, files); }
    catch { return; }
    await retire(home, copy);
  }, { timeoutMs: 0 });
}

async function manifest(home, row) {
  runRoot(home, row);
  const cache = cacheDirectory({ home, serverUrl: row.server_url }, row.name);
  if (row.repository !== join(cache, "repository")) throw unsafe();
  for (const path of [join(home, "cache"), cache, row.repository, join(row.repository, ".git")]) await directory(path);
  return committedFiles(row.repository, row.commit_id);
}

// Only locally registered, successful runs with a newer success for the
// same name and commit are candidates. Never trust paths taken from logs.
export async function runSpace({ home }, apply) {
  if (apply !== undefined && (typeof apply !== "string" || !/^[a-f0-9]{64}$/u.test(apply))) throw unsafe();
  return withCacheLock(lock(home), async () => {
    const rows = await withClientDatabase(home, db => db.prepare(`
      SELECT r.id,r.directory,r.name,r.commit_id,c.server_url,c.repository
      FROM runs r JOIN cache_versions c USING(name,commit_id)
      WHERE r.exit_code=0 AND json_extract(r.record_json,'$.logError') IS NULL AND r.rowid NOT IN
        (SELECT max(rowid) FROM runs WHERE exit_code=0 GROUP BY name,commit_id)
      GROUP BY r.id HAVING count(*)=1 ORDER BY c.repository,r.commit_id,r.id`).all());
    const plans = [];
    let group, files, bytes = 0;
    for (const row of rows) {
      const key = JSON.stringify([row.repository, row.commit_id, row.name, row.server_url]);
      if (group !== key) {
        group = key;
        files = await manifest(home, row).catch(() => null);
      }
      if (!files) continue;
      const copy = await inspect(home, row, files).catch(() => null);
      if (!copy) continue;
      plans.push({ row, proof: copy.proof, files });
      bytes += copy.bytes;
    }
    const token = createHash("sha256").update(JSON.stringify(plans.map(p => p.proof))).digest("hex");
    if (apply !== undefined) {
      if (apply !== token) throw Object.assign(unsafe(), { code: "RUN_SPACE_CHANGED", status: 409 });
      for (const plan of plans) {
        const copy = await inspect(home, plan.row, plan.files);
        if (copy.proof !== plan.proof) throw unsafe();
        await retire(home, copy);
      }
    }
    return { dryRun: !apply, copies: plans.length, bytes, skipped: rows.length - plans.length,
      ...diskSpace(home), ...(!apply && plans.length ? { token } : {}) };
  }, { timeoutMs: 0 });
}
