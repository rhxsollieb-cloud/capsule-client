import { setTimeout as delay } from "node:timers/promises";
import { scopedApi } from "../api/scope.mjs";
import { authorize, checkGrant, checkLogin, identity, recent, root } from "./access.mjs";
import { receipt } from "./changes.mjs";
import { conflict, locate, read, submit } from "./copy.mjs";
import { active, denied, first, invalid, issue, jobRow, spaceRow, transaction } from "./store.mjs";
import { directory } from "./directory.mjs";
import { drain } from "./worker.mjs";

function detail(db, job, row) {
  const blocked = first(db, row.space);
  const needs = db.prepare(`SELECT needs FROM work_deps JOIN work_jobs ON work_jobs.id=needs
    WHERE work_deps.id=? AND state<>'confirmed'`).all(job.id).map(r => r.needs);
  if (blocked && blocked.seq < job.seq) needs.push(blocked.id);
  return { ...receipt(job), name: row.name, project: row.project, scope: row.host, incarnation: row.incarnation,
    previous: job.previous, initialToken: job.initial_token, initialCommit: job.initial_head,
    created: job.created, attempts: job.attempts, due: job.due, needs,
    parts: db.prepare("SELECT entry,baseline,before_head AS beforeCommit,event AS eventId,actual AS [commit] FROM work_parts WHERE id=? ORDER BY pos").all(job.id) };
}

async function status(api, user, { id, name, project, limit = 50, offset = 0, history = false } = {}, all = false) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
    throw invalid("分页范围无效");
  const rows = await transaction(user.home, db => {
    if (id) return [locate(db, api, user, id)];
    return db.prepare(`SELECT DISTINCT s.* FROM work_spaces s JOIN work_jobs j USING(space)
      WHERE owner=? AND (? OR (host=? AND incarnation=?)) AND (? OR ${active})
      AND (? IS NULL OR name=?) AND (? IS NULL OR project=?)`).all(user.owner, +all, api.scope?.name ?? "",
        api.scope?.incarnation ?? "", +!!history, name ?? null, name ?? null, project ?? null, project ?? null);
  }, false);
  for (const row of rows) {
    if (row.auth === user.auth && row.expires > Date.now() && Date.now() - row.checked < recent) continue;
    try {
      const target = all && row.host ? await scopedApi(api, row.host, row.incarnation) : api;
      await authorize(target, user, row);
    } catch (error) {
      if (id || ![403,404,409].includes(error.status)) throw error;
    }
  }
  checkLogin(api);
  return transaction(user.home, db => {
    if (id) {
      const row = checkGrant(db, user, spaceRow(db, rows[0].space));
      return detail(db, jobRow(db, id), row);
    }
    const values = [user.owner, user.auth, Date.now(), +all, api.scope?.name ?? "", api.scope?.incarnation ?? "",
      +!!history, name ?? null, name ?? null, project ?? null, project ?? null];
    const where = `FROM work_jobs j JOIN work_spaces s USING(space) WHERE owner=? AND auth=? AND expires>?
      AND (? OR (host=? AND incarnation=?)) AND (? OR ${active})
      AND (? IS NULL OR name=?) AND (? IS NULL OR project=?)`;
    const counts = Object.fromEntries(db.prepare("SELECT state,count(*) n " + where + " GROUP BY state")
      .all(...values).map(r => [r.state,r.n]));
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const items = db.prepare("SELECT j.* " + where + (history ? " ORDER BY seq DESC" : " ORDER BY seq") + " LIMIT ? OFFSET ?")
      .all(...values, limit, offset).map(job => detail(db, job, checkGrant(db, user, spaceRow(db, job.space))));
    return { counts, total, items, nextOffset: offset + items.length < total ? offset + items.length : null };
  }, false);
}

async function wait(api, user, { id, timeoutMs = 30000 }) {
  if (!id || !Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 1800000) throw invalid("请指定工作项与等待毫秒数");
  const deadline = Date.now() + timeoutMs;
  let current = id;
  for (;;) {
    const item = await status(api, user, { id: current });
    if (item.state === "merged") { current = item.successor; continue; }
    if (item.state === "confirmed") return { ...item, requested: id };
    if (["failed","discarded","conflict"].includes(item.state) || Date.now() >= deadline)
      throw Object.assign(issue("WORK_WAIT", "工作项尚未确认，请按原编号核对", 409), { result: item });
    await Promise.race([drain(api, user, { limit: 2 }), delay(Math.max(0, deadline - Date.now()), null, { ref: false })]);
    await delay(Math.min(100, Math.max(0, deadline - Date.now())));
  }
}

export const operations = ["stat","read","submit","status","flush","wait","inspect","resolve","recover","context","directory"];
export function workingCopy(api) {
  const call = async (op, input = {}) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("工作副本请求需要对象");
    const user = await identity(api);
    switch (op) {
      case "directory": return directory(api, user, input);
      case "context": return { scope: api.scope?.name, incarnation: api.scope?.incarnation, owner: user.owner, principalId: user.principal };
      case "stat": return read(api, user, input, true);
      case "read": return read(api, user, input);
      case "submit": return submit(api, user, input);
      case "status": return status(api, user, input);
      case "flush": return drain(api, user, { limit: input.limit, concurrency: input.concurrency, force: true });
      case "wait": return wait(api, user, input);
      case "inspect": return conflict(api, user, input);
      case "resolve": return conflict(api, user, input, true);
      case "recover": {
        const row = await transaction(user.home, db => locate(db, api, user, input.id), false);
        await authorize(api, user, row);
        return transaction(user.home, db => {
          checkGrant(db, user, spaceRow(db, row.space));
          const part = db.prepare(`SELECT entry,bytes FROM work_parts JOIN work_jobs USING(id)
            WHERE id=? AND pos=? AND state='discarded'`).get(input.id, input.pos ?? 0);
          if (!part) throw invalid("未找到归档的本地原件");
          return { entry: part.entry, ...(part.bytes ? { bytes: Buffer.from(part.bytes) } : { deleted: true }) };
        }, false);
      }
    }
  };
  return Object.freeze(Object.fromEntries(operations.map(op => [op, input => call(op, input)])));
}

// Only the desktop host can aggregate different internal libraries.
export async function overview(api, input = {}) {
  if (api !== root(api)) throw denied();
  const user = await identity(api, { cachedOnly: true });
  if (!user) return { items: [], total: 0, counts: {} };
  const value = await status(api, user, { limit: input.limit, offset: input.offset }, true);
  if (!input.opened) return value;
  const opened = await transaction(user.home, db => db.prepare(`
    SELECT s.name,s.project,s.host AS scope,s.incarnation,b.entry,s.head AS [commit]
    FROM work_spaces s JOIN work_base b USING(space)
    WHERE s.auth=? AND s.owner=? AND s.expires>? AND b.bytes IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM work_jobs j WHERE j.space=s.space AND ${active})
    ORDER BY s.checked DESC,b.rowid DESC LIMIT 20`).all(user.auth, user.owner, Date.now()), false);
  checkLogin(api);
  return { ...value, opened, principalId: user.principal };
}

export function background(api, onError) {
  let running, closed = false;
  async function tick() {
    if (closed || running || !api.config?.token) return;
    running = (async () => {
      const user = await identity(api, { cachedOnly: true });
      if (user && !closed) await drain(api, user, { all: true, stopped: () => closed });
    })().catch(onError).finally(() => { running = null; });
  }
  const timer = setInterval(tick, 1250);
  timer.unref();
  return async () => { closed = true; clearInterval(timer); await running; };
}
