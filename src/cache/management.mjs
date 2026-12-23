import { existsSync } from "node:fs";
import { extname } from "node:path";
import { embeddedKind } from "../../web/markdown-paths.mjs";
import { budget, contentLimits, diskSpace, GB, trim } from "./content-budget.mjs";
import { moveContent } from "./content-move.mjs";
import { ContentCache, derivedEntry } from "./content-store.mjs";

export const cacheFields = ["limitGB", "clear", "moveTo", "resetLocation", "dryRun", "revision"];

function validate(input) {
  const { limitGB, clear, moveTo, resetLocation, dryRun, revision } = input;
  if (Object.keys(input).some(key => !cacheFields.includes(key)) ||
    [clear, resetLocation, dryRun].some(value => value !== undefined && typeof value !== "boolean") ||
    (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) ||
    (moveTo !== undefined && (typeof moveTo !== "string" || !moveTo.trim())))
    throw new Error("缓存操作参数无效");
  if (limitGB !== undefined && (!Number.isSafeInteger(limitGB) || limitGB < 0 || limitGB > 1000000))
    throw new Error("缓存上限需要 0 到 1000000 之间的整数 GB");
  const actions = [limitGB !== undefined, clear, moveTo !== undefined, resetLocation].filter(Boolean);
  if (actions.length > 1 || (!actions.length && dryRun)) throw new Error("请单独选择限额、清空、迁移或恢复默认位置");
}

const textTypes = new Set([
  ".txt", ".md", ".markdown", ".mdx", ".csv", ".tsv", ".log", ".json", ".jsonl", ".jsonc",
  ".yaml", ".yml", ".toml", ".xml", ".cfg", ".conf", ".ini", ".htm", ".html", ".css",
  ".js", ".mjs", ".cjs", ".ts", ".jsx", ".tsx", ".py", ".sql",
]);
const documentTypes = new Set([
  ".pdf", ".doc", ".docx", ".docm", ".xls", ".xlsx", ".xlsm", ".ppt", ".pptx", ".pptm",
  ".rtf", ".odt", ".ods", ".odp", ".wps", ".et", ".dps",
]);

function cacheCategory(path) {
  if (path === derivedEntry) return "derived";
  const suffix = extname(path).toLowerCase();
  if (!suffix) return "other";
  if (textTypes.has(suffix)) return "text";
  if (documentTypes.has(suffix)) return "document";
  // Include formats stored by Skills even when the Markdown reader cannot play them.
  if ([".bmp", ".tif", ".tiff", ".heic", ".heif", ".jxl", ".svg"].includes(suffix)) return "image";
  if ([".m4v", ".avi", ".mkv", ".mpeg", ".mpg", ".wmv", ".flv", ".3gp", ".mts", ".m2ts"].includes(suffix)) return "video";
  if ([".flac", ".aac", ".opus", ".aif", ".aiff", ".amr", ".wma"].includes(suffix)) return "audio";
  return embeddedKind(suffix) ?? "other";
}

function usageByCategory(db) {
  const byCategory = {
    image: { entries: 0, usedBytes: 0 },
    video: { entries: 0, usedBytes: 0 },
    audio: { entries: 0, usedBytes: 0 },
    text: { entries: 0, usedBytes: 0 },
    document: { entries: 0, usedBytes: 0 },
    derived: { entries: 0, usedBytes: 0 },
    other: { entries: 0, usedBytes: 0 },
  };
  const rows = db.prepare("SELECT coalesce(nullif(entry,''),name) AS path, size FROM content_cache");
  for (const { path, size } of rows.iterate()) {
    const bucket = byCategory[cacheCategory(path)];
    bucket.entries++;
    bucket.usedBytes += size;
  }
  const { image, video, audio } = byCategory;
  return { byCategory, mediaByExtension: { image, video, audio } };
}

function status(cache, db) {
  const policy = budget(db);
  return {
    location: policy.location ?? cache.root, defaultLocation: cache.root, isDefault: policy.location === null,
    limitGB: policy.max_bytes / GB, limitBytes: policy.max_bytes, usedBytes: policy.used_bytes,
    entries: policy.entries, ...usageByCategory(db), revision: policy.revision, ...diskSpace(cache.files),
  };
}

function resize(cache, db, input) {
  const totalBytes = input.clear ? 0 : input.limitGB * GB;
  const targets = { totalBytes, entries: totalBytes === 0 ? 0 : contentLimits.entries };
  if (input.dryRun) return trim(db, targets);
  db.exec("BEGIN IMMEDIATE");
  try {
    const removed = trim(db, { ...targets, remove: row => cache.remove(row) });
    if (!totalBytes && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='preview_sources'").get())
      db.exec("DELETE FROM preview_sources");
    if (!input.clear) db.prepare("UPDATE content_budget SET max_bytes=?,revision=revision+1").run(totalBytes);
    db.exec("COMMIT");
    return removed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function manageCache(config, input = {}) {
  validate(input);
  const cache = new ContentCache(config);
  if (existsSync(cache.moving)) throw new Error("原件缓存正在迁移，请稍后查看位置");
  return cache.exclusive(async () => {
    const policy = await cache.database(db => budget(db));
    if (input.revision !== undefined && input.revision !== policy.revision)
      throw Object.assign(new Error("缓存已变化，请刷新后重新预览"), { status: 409, code: "CACHE_CHANGED" });
    const dryRun = Boolean(input.dryRun);
    let result = {};
    if (input.resetLocation || input.moveTo !== undefined) {
      result = await moveContent(cache, policy, input.resetLocation ? null : input.moveTo, dryRun);
    } else if (input.clear || input.limitGB !== undefined) {
      const removed = await cache.database(db => resize(cache, db, input));
      result = { removeEntries: removed.removed, removeBytes: removed.bytes, nextLimitGB: input.limitGB ?? policy.max_bytes / GB };
    }
    return { ...await cache.database(db => status(cache, db)), dryRun, ...result };
  });
}
