import { randomUUID } from "node:crypto";
import { entryPath } from "../system/paths.mjs";
import { bodyEntries, directoryKinds } from "../../web/capsule-kinds.mjs";
import { checkGrant } from "./access.mjs";
import { active, digest, first, invalid, issue, jobRow, key, latest, spaceRow, stale } from "./store.mjs";

export const maxBytes = 128 * 1024 ** 2;
const maxGroupBytes = 256 * 1024 ** 2;
export function nativeEntry(row, value) {
  if (!directoryKinds.has(row.kind)) {
    if (value !== undefined && value !== row.name) throw invalid("单文件只能访问自身");
    return "";
  }
  const entry = entryPath(value ?? bodyEntries[row.kind]).normalize("NFC");
  if (row.kind === "database" && entry === "data.sqlite") throw invalid("数据库请使用事务或导入接口");
  return entry;
}

export function prepare(row, input) {
  const { revision, changes, mergeKey = null, requestId = randomUUID(), after = [] } = input;
  if (typeof requestId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId) ||
      typeof revision !== "string" || !revision || !Array.isArray(changes) || !changes.length || changes.length > 1000 ||
      !Array.isArray(after) || after.length > 100 || after.some(id => typeof id !== "string"))
    throw invalid("需要工作版本、有效请求编号、依赖列表和 1–1000 项变更");
  const seen = new Set();
  let size = 0;
  const parts = changes.map(change => {
    if (!change || typeof change !== "object" || Object.keys(change).some(field =>
      !["entry","text","bytes","base64","delete","retain"].includes(field))) throw invalid("变更包含未知字段");
    const { retain = true } = change;
    if (typeof retain !== "boolean" || !retain && change.delete === true)
      throw invalid("retain 需为布尔值，删除操作必须保留删除标记");
    const entry = nativeEntry(row, change.entry);
    if (seen.has(entry)) throw invalid("一次提交不可重复操作同一路径");
    seen.add(entry);
    if (["text", "bytes", "base64", "delete"].filter(k => change[k] !== undefined).length !== 1)
      throw invalid("每个原件需指定一种内容或删除操作");
    let bytes;
    if (typeof change.text === "string") bytes = Buffer.from(change.text);
    else if (change.bytes instanceof Uint8Array) bytes = Buffer.from(change.bytes);
    else if (typeof change.base64 === "string" && Buffer.from(change.base64, "base64").toString("base64") === change.base64)
      bytes = Buffer.from(change.base64, "base64");
    else if (change.delete === true && entry && entry !== bodyEntries[row.kind]) bytes = null;
    else throw invalid("原件内容或删除路径无效");
    size += bytes?.length ?? 0;
    if (bytes?.length > maxBytes || size > maxGroupBytes) throw invalid("工作原件最多 128 MiB，单组最多 256 MiB");
    return { entry, bytes, retain };
  });
  if (mergeKey !== null && (typeof mergeKey !== "string" || !mergeKey || mergeKey.length > 256 ||
      parts.length !== 1 || !parts[0].bytes || after.length)) throw invalid("仅无额外依赖的单个替换快照可声明合并键");
  // Keep default request fingerprints stable across client upgrades.
  const files = parts.map(({ entry, bytes, retain }) => {
    const hash = bytes && digest(bytes);
    return retain ? [entry, hash] : [entry, hash, false];
  });
  return { revision, parts, mergeKey, id: requestId, after, fingerprint: key(row.space, revision, mergeKey, after, files) };
}

export const version = id => "local:" + id;
export function receipt(job) {
  return { id: job.id, state: job.state, revision: version(job.id), done: job.done, total: job.total,
    ...(job.successor && { successor: job.successor }), ...(job.event && { eventId: job.event }),
    ...(job.actual && { commit: job.actual, token: job.result_token }), ...(job.code && { code: job.code }) };
}

export function enqueue(db, user, space, change) {
  const row = checkGrant(db, user, spaceRow(db, space), true);
  const { id, parts, fingerprint, revision, mergeKey, after } = change;
  const prior = jobRow(db, id);
  if (prior) {
    if (prior.space !== space || prior.fingerprint !== fingerprint) throw issue("REQUEST_REUSED", "请求编号已被使用");
    return receipt(prior);
  }
  if (row.revision !== revision && !(row.revision.startsWith("local:") && row.head === revision && !first(db, space)))
    throw stale();
  for (const needs of new Set(after)) {
    const other = jobRow(db, needs);
    const origin = other && spaceRow(db, other.space);
    if (!origin || origin.owner !== row.owner || origin.auth !== row.auth || origin.incarnation !== row.incarnation ||
        origin.host !== row.host || origin.project !== row.project || ["discarded","merged"].includes(other.state))
      throw invalid("依赖必须是本库同工程中的有效操作");
    checkGrant(db, user, origin);
    db.prepare("INSERT INTO work_deps VALUES(?,?)").run(id, needs);
  }
  const tail = latest(db, space);
  if (mergeKey && tail?.merge_key === mergeKey && tail.state === "queued" && tail.attempts === 0 &&
      !db.prepare("SELECT 1 FROM work_deps WHERE needs=?").get(tail.id) &&
      db.prepare("SELECT entry FROM work_parts WHERE id=?").get(tail.id).entry === parts[0].entry) {
    db.prepare("UPDATE work_jobs SET state='merged',successor=? WHERE id=?").run(id, tail.id);
    db.prepare("DELETE FROM work_parts WHERE id=?").run(tail.id);
  }
  db.prepare(`INSERT INTO work_jobs(id,space,fingerprint,previous,initial_token,initial_head,merge_key,state,created,total,due)
    VALUES(?,?,?,?,?,?,?,'queued',?,?,?)`).run(id, space, fingerprint, revision, row.token, row.head, mergeKey, Date.now(), parts.length,
      mergeKey ? Date.now() + 250 : 0);
  const insert = db.prepare("INSERT INTO work_parts(id,pos,entry,bytes,retain) VALUES(?,?,?,?,?)");
  parts.forEach(({ entry, bytes, retain }, pos) => insert.run(id, pos, entry, bytes, +retain));
  db.prepare("UPDATE work_spaces SET revision=? WHERE space=?").run(version(id), space);
  return receipt(jobRow(db, id));
}

export function localEntry(db, space, entry) {
  const part = db.prepare(`SELECT bytes FROM work_jobs j JOIN work_parts p USING(id)
    WHERE space=? AND ${active} AND entry=? ORDER BY seq DESC LIMIT 1`).get(space, entry);
  return part ?? db.prepare("SELECT bytes FROM work_base WHERE space=? AND entry=?").get(space, entry);
}

export function snapshot(db, row) {
  const pending = first(db, row.space);
  return { name: row.name, kind: row.kind, project: row.project, editable: !!row.editable, revision: pending ? row.revision : row.head,
    lastRevision: row.revision, commit: row.head, token: row.token, state: pending?.state ?? "confirmed", ...(pending && { id: pending.id }) };
}
