import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { withClientDatabase } from "../storage/database.mjs";
import { capsuleName, regularEntry } from "../system/paths.mjs";

const receiptName = "production-receipt.json";
const maxReceiptBytes = 64 * 1024;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const columns = ["id", "skill", "episode", "tool", "action", "started_at", "finished_at", "exit_code", "context", "details_json"];
const detailKeys = ["provider", "model", "jobId", "providerStatus", "duration", "estimatedCost", "cost", "currency", "output", "inputs", "promptDigest", "requestDigest", "costBasis", "usage"];
const inputKeys = ["name", "role", "kind", "sha256", "bytes", "size"];
const usageKeys = ["billedMilliseconds", "calculatedYuan", "duration_ms", "durationMs", "duration", "seconds", "input_tokens", "output_tokens", "total_tokens", "cached_tokens", "prompt_tokens", "completion_tokens", "inputTokens", "outputTokens", "totalTokens", "cachedTokens", "characters", "bytes"];
const schema = `CREATE TABLE IF NOT EXISTS production_events (
  id TEXT PRIMARY KEY NOT NULL, skill TEXT NOT NULL, episode TEXT NOT NULL, tool TEXT NOT NULL,
  action TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT NOT NULL, exit_code INTEGER NOT NULL,
  context TEXT NOT NULL, details_json TEXT NOT NULL
)`;

// Duplicate delivery of the same receipt is safe. A reused ID with different data violates NOT NULL.
const matching = columns.slice(1).map((key) => `production_events.${key} = excluded.${key}`).join(" AND ");
const insert = `INSERT INTO production_events (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})
  ON CONFLICT(id) DO UPDATE SET skill = CASE WHEN ${matching} THEN excluded.skill ELSE NULL END`;

export function productionReceiptPath(directory) {
  return join(directory, receiptName);
}

function bad(field) {
  throw new Error("生产回执字段无效：" + field);
}

function validText(value, field, max = 768) {
  if (typeof value !== "string" || value.length > max || /[\x00-\x1f\x7f]/u.test(value) ||
      /(?:https?:\/\/|Bearer\s+|X-Amz-(?:Credential|Signature)=)/iu.test(value)) bad(field);
  return value;
}

function objectKeys(value, allowed, field) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => !allowed.includes(key))) bad(field);
  return Object.entries(value).sort(([a], [b]) => a.localeCompare(b, "en"));
}

function simple(value, field) {
  if (typeof value === "number" && Number.isFinite(value) || value === null) return value;
  return validText(value, field);
}

function details(value) {
  const normalized = {};
  for (const [field, item] of objectKeys(value, detailKeys, "details")) {
    if (field === "inputs") {
      if (!Array.isArray(item) || item.length > 64) bad(field);
      normalized.inputs = item.map((input) => {
        if (typeof input === "string") return validText(input, field);
        return Object.fromEntries(objectKeys(input, inputKeys, field).map(([k, v]) => [k, simple(v, k)]));
      });
    } else if (field === "usage" && item !== null) {
      normalized.usage = Object.fromEntries(objectKeys(item, usageKeys, field).map(([key, count]) => {
        if (!Number.isFinite(count) || count < 0) bad(key);
        return [key, count];
      }));
    } else if (Array.isArray(item)) {
      if (item.length > 64) bad(field);
      normalized[field] = item.map((v) => simple(v, field));
    } else {
      normalized[field] = simple(item, field);
    }
  }
  return normalized;
}

function row(skill, event) {
  objectKeys(event, ["version", "id", "episode", "tool", "action", "startedAt", "finishedAt", "exitCode", "context", "details"], "receipt");
  if (event.version !== 1 || typeof event.id !== "string" || !uuid.test(event.id)) bad("version/id");
  if (!Number.isSafeInteger(event.exitCode)) bad("exitCode");
  for (const field of ["startedAt", "finishedAt"]) {
    const value = validText(event[field], field, 64);
    if (!Number.isFinite(Date.parse(value)) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) bad(field);
  }
  if (Date.parse(event.finishedAt) < Date.parse(event.startedAt)) bad("finishedAt");
  for (const field of ["tool", "action"]) if (!validText(event[field], field, 160).trim()) bad(field);
  return [event.id, skill, validText(event.episode ?? "", "episode", 256), event.tool, event.action,
    event.startedAt, event.finishedAt, event.exitCode, validText(event.context ?? "", "context"), JSON.stringify(details(event.details))];
}

async function readReceipt(home, id, optional) {
  const entry = "runs/" + id + "/" + receiptName;
  if (!uuid.test(id)) throw new Error("需要有效的本机运行 ID");
  // Only missing receipts may be skipped; a symlink or a non-regular file is an error.
  try { await lstat(join(home, entry)); }
  catch (error) { if (optional && error.code === "ENOENT") return; throw error; }
  const file = await regularEntry(home, entry);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxReceiptBytes) throw new Error("生产回执必须是 64 KiB 以内的普通文件");
    const buffer = Buffer.alloc(maxReceiptBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxReceiptBytes) throw new Error("生产回执超过 64 KiB");
    try { return JSON.parse(buffer.toString("utf8", 0, length)); }
    catch { throw new Error("生产回执不是有效 JSON"); }
  } finally { await handle.close(); }
}

export async function publishProductionReceipt(api, cap, record, { optional = false } = {}) {
  const name = capsuleName(cap);
  const event = await readReceipt(api.config.home, record.id, optional);
  if (event === undefined) return;
  const parameters = row(record.name, event);
  for (let attempt = 1; ; attempt++) {
    const target = await api.json(api.path(name));
    if (target.kind !== "database") throw new Error("--journal-cap 目标必须为 database 类别");
    try {
      const result = await api.json(api.path(name, "write"), "POST", {
        token: target.token,
        statements: [{ sql: schema }, { sql: insert, parameters }],
      });
      return { name, id: event.id, commit: result.commit };
    } catch (error) {
      if (error.code !== "VERSION_CONFLICT" || error.eventId || attempt >= 3) throw error;
    }
  }
}

export async function replayProductionReceipt(api, id, cap) {
  if (!uuid.test(id)) throw new Error("需要有效的本机运行 ID");
  const record = await withClientDatabase(api.config.home, (db) =>
    db.prepare("SELECT id, name FROM runs WHERE id = ?").get(id));
  if (!record) throw new Error("本机运行记录不存在：" + id);
  return publishProductionReceipt(api, cap, record);
}
