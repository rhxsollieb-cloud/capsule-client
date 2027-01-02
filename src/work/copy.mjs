import { setTimeout as delay } from "node:timers/promises";
import { boundedBytes, revalidatedContent } from "../cache/content.mjs";
import { authorize, checkGrant, checkLogin, getHead, revoke, versionEvent } from "./access.mjs";
import { enqueue, localEntry, maxBytes, nativeEntry, prepare, snapshot } from "./changes.mjs";
import { active, first, invalid, issue, jobRow, spaceRow, stale, transaction } from "./store.mjs";

export async function original(api, row, entry, token = row.token, report) {
  const { response, cacheHit } = await revalidatedContent(api, row.name, entry || undefined, { expectedToken: token, allowStreaming: true });
  report?.(cacheHit ? "cache" : "network");
  return boundedBytes(response, maxBytes);
}

export async function read(api, user, input, metadata = false) {
  const { localOnly = false, retain = true } = input;
  if (typeof localOnly !== "boolean" || typeof retain !== "boolean") throw invalid("localOnly 和 retain 需为布尔值");
  const prior = await authorize(api, user, input, { fresh: input.fresh === true, retryRead: true });
  const entry = metadata ? null : nativeEntry(prior, input.entry);
  function checked(db) {
    checkLogin(api);
    const row = checkGrant(db, user, spaceRow(db, prior.space));
    if (row.revision !== prior.revision) throw stale();
    return row;
  }
  function load(db, token, bytes, source) {
    const row = checked(db);
    const current = snapshot(db, row);
    if (input.revision !== undefined && input.revision !== current.revision && input.revision !== row.revision) throw stale();
    if (metadata) return current;
    const result = localEntry(db, row.space, entry);
    if (result?.bytes === null) return { ...current, deleted: true };
    if (result) return { ...current, bytes: Buffer.from(result.bytes), ...(input.reportSource && { source: "cache" }) };
    if (localOnly) return { ...current, notLocal: true };
    if (!bytes) return;
    if (row.token !== token) throw stale();
    if (retain) db.prepare("INSERT INTO work_base VALUES(?,?,?)").run(row.space, entry, bytes);
    return { ...current, bytes, ...(input.reportSource && { source }) };
  }
  const local = await transaction(user.home, db => load(db), false);
  if (local) return local;
  let token = prior.token;
  for (let attempt = 0; ; attempt++) {
    try {
      let source;
      const bytes = await original(api, prior, entry, token, value => { source = value; });
      return await transaction(user.home, db => load(db, token, bytes, source), retain);
    } catch (error) {
      // A missing entry alone is not a missing Cap.
      if (error.status === 401 || error.status === 403) await revoke(user, prior.space, error);
      if (error.status === 404) await authorize(api, user, input, { online: true });
      if (attempt >= 3 || !prior.revision.startsWith("local:") ||
          !["CONTENT_VERSION_CHANGED", "WORK_CHANGED"].includes(error.code)) throw error;
      // Only an accepted local receipt can advance the token without changing
      // lastRevision. A response may arrive just before its SQLite commit.
      for (let poll = 0; ; poll++) {
        const current = await transaction(user.home, db => snapshot(db, checked(db)), false);
        if (current.token !== token) {
          token = current.token;
          break;
        }
        if (poll >= 5 || current.state !== "sending") throw error;
        await delay(25);
      }
    }
  }
}

export async function submit(api, user, input) {
  const row = await authorize(api, user, input, { retryRead: true });
  const change = prepare(row, input);
  checkLogin(api);
  return transaction(user.home, db => enqueue(db, user, row.space, change));
}

export function locate(db, api, user, id) {
  const job = jobRow(db, id);
  const row = job && spaceRow(db, job.space);
  if (!row || row.owner !== user.owner || row.host !== (api.scope?.name ?? "") ||
      row.incarnation !== (api.scope?.incarnation ?? "")) throw issue("WORK_MISSING", "未找到该工作项", 404);
  return row;
}

export async function conflict(api, user, input, resolve = false) {
  const { id, strategy, revision, remoteToken } = input;
  const target = await transaction(user.home, db => locate(db, api, user, id), false);
  const row = await authorize(api, user, target, { online: true });
  const head = await getHead(api, row.name);
  if (head.token !== row.token && await versionEvent(api, row.name, row.head) !== row.anchor) throw stale();
  if (resolve && (row.revision !== revision || head.token !== remoteToken)) throw stale();
  const entry = resolve ? undefined : nativeEntry(row, input.entry);
  if (resolve) head.eventId = await versionEvent(api, row.name, head.commit);
  const change = resolve && strategy === "merge" ? prepare(row, input) : null;
  let remote;
  if (!resolve) {
    try { remote = await original(api, row, entry, head.token); }
    catch (error) {
      if (error.status !== 404 || (await getHead(api, row.name)).token !== head.token) throw error;
      remote = null;
    }
  }
  checkLogin(api);
  return transaction(user.home, db => {
    const current = checkGrant(db, user, spaceRow(db, row.space), resolve);
    const job = first(db, row.space);
    if (job?.claim || job?.id !== id || current.revision !== row.revision || current.token !== row.token ||
        !["conflict", "failed", "uncertain"].includes(job.state)) throw stale();
    if (!resolve) {
      const entries = db.prepare(`SELECT DISTINCT entry FROM work_parts JOIN work_jobs USING(id)
        WHERE space=? AND ${active}`).all(row.space).map(item => item.entry);
      const local = localEntry(db, row.space, entry)?.bytes;
      return { ...snapshot(db, current), remoteToken: head.token, remoteCommit: head.commit, entries,
        local: local ? Buffer.from(local) : null, remote };
    }
    if (!["merge","remote"].includes(strategy)) throw invalid("请指定 merge 或 remote");
    if (job.state === "uncertain" && (job.event || input.reviewed !== true))
      throw issue("WORK_UNKNOWN", "请先查询原事件或核对无回执请求的实际结果");
    // Keep all original payloads for recovery. Never replay a dependent
    // snapshot built from a branch the caller just abandoned.
    db.prepare(`UPDATE work_jobs SET state='discarded' WHERE space=? AND ${active}`).run(row.space);
    db.prepare(`UPDATE work_jobs SET state='failed',code='DEPENDENCY_DISCARDED'
      WHERE state='queued' AND id IN (SELECT d.id FROM work_deps d JOIN work_jobs j ON j.id=d.needs WHERE j.space=? AND j.state='discarded')`).run(row.space);
    db.prepare("DELETE FROM work_base WHERE space=?").run(row.space);
    db.prepare("UPDATE work_spaces SET head=?,token=?,revision=?,anchor=? WHERE space=?")
      .run(head.commit, head.token, change ? revision : head.commit, head.eventId, row.space);
    if (change) {
      if (jobRow(db, change.id)) throw invalid("合并请使用新的请求编号");
      return enqueue(db, user, row.space, change);
    }
    return snapshot(db, spaceRow(db, row.space));
  });
}
