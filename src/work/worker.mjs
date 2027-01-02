import { randomUUID } from "node:crypto";
import { scopedApi } from "../api/scope.mjs";
import { seedUploads } from "../cache/content-seed.mjs";
import { contentLimits, transferTimeout } from "../cache/content-store.mjs";
import { checkGrant, checkLogin, getHead, lifetime, network, revoke, root, versionEvent } from "./access.mjs";
import { active, denied, invalid, issue, jobRow, spaceRow, transaction } from "./store.mjs";
import { original } from "./copy.mjs";

const claimMs = 45000;
const backoff = attempts => Math.min(60000, 500 * 2 ** Math.min(7, attempts));
const unknown = () => issue("WORK_UNKNOWN", "写入结果待核对", 502);

function claim(db, user, api, { all, concurrency, force, seen }) {
  const now = Date.now();
  if (db.prepare("SELECT count(*) n FROM work_jobs WHERE deadline>?").get(now).n >= concurrency) return;
  // A dead owner in 'sending' can only be replaced by a query, even when it
  // died between the SQLite commit and the first byte leaving this process.
  const job = db.prepare(`SELECT j.* FROM work_jobs j JOIN work_spaces s USING(space)
    WHERE owner=? AND (? OR (host=? AND incarnation=?))
    AND j.state IN ('queued','checking','sending','uncertain') AND deadline<=?
    AND (due<=? OR ? AND j.state='queued')
    AND (j.seq || '/' || j.done) NOT IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM work_jobs earlier WHERE earlier.space=j.space AND earlier.seq<j.seq AND ${active})
    AND NOT EXISTS (SELECT 1 FROM work_deps d JOIN work_jobs prev ON prev.id=d.needs WHERE d.id=j.id AND prev.state<>'confirmed')
    AND NOT EXISTS (SELECT 1 FROM work_spaces s2 JOIN work_jobs running USING(space)
      WHERE s2.name=s.name AND s2.host=s.host AND s2.incarnation=s.incarnation AND running.deadline>?)
    ORDER BY j.due,j.seq LIMIT 1`).get(user.owner, +all, api.scope?.name ?? "", api.scope?.incarnation ?? "",
      now, now, +force, JSON.stringify([...seen]), now);
  if (!job) return;
  const query = ["sending","uncertain"].includes(job.state);
  const claim = randomUUID();
  db.prepare("UPDATE work_jobs SET claim=?,deadline=?,state=? WHERE id=?")
    .run(claim, now + claimMs, query ? "uncertain" : "checking", job.id);
  const part = db.prepare("SELECT * FROM work_parts WHERE id=? AND pos=?").get(job.id, job.done);
  return { job, row: spaceRow(db, job.space), part, query, claim };
}

async function write(api, row, part, owned) {
  const large = part.bytes?.length > contentLimits.fileBytes;
  const headers = { "If-Match": row.token, "Content-Type": "application/octet-stream" };
  const request = { method: part.bytes === null ? "DELETE" : "PUT", headers, body: part.bytes ?? undefined };
  let heartbeat;
  if (large) {
    // A slow upload can outlive the claim. Renew only while still its owner,
    // leaving normal crash recovery at 45 seconds, never a second PUT.
    const lost = new AbortController();
    const renew = () => owned(db => db.prepare("UPDATE work_jobs SET deadline=? WHERE id=? AND state='sending'")
      .run(Date.now() + claimMs, part.id).changes);
    heartbeat = setInterval(() => {
      renew().then(ok => { if (!ok) lost.abort(); }, error => lost.abort(error));
    }, claimMs / 3);
    heartbeat.unref();
    request.signal = AbortSignal.any([lost.signal, AbortSignal.timeout(transferTimeout)]);
    headers["Content-Length"] = String(part.bytes.length);
    request.duplex = "half";
    request.body = (async function* () {
      const chunk = 256 * 1024;
      for (let offset = 0; offset < part.bytes.length; offset += chunk)
        yield part.bytes.subarray(offset, offset + chunk);
    })();
  }
  try {
    const response = await api.response(api.path(row.name, "content", { entry: part.entry || undefined }), request);
    try { return await response.json(); }
    catch { throw unknown(); }
  } finally { clearInterval(heartbeat); }
}

async function reconcile(api, row, part, head) {
  let id = part.event;
  if (!id) {
    if (head.token === part.baseline) throw unknown();
    // No idempotency key in v3. Observe the exact intended state on a direct
    // successor only. A different, later or unchanged head requires review.
    id = await versionEvent(api, row.name, head.commit);
    try {
      const bytes = await original(api, row, part.entry, head.token);
      if (!part.bytes || !bytes.equals(part.bytes)) throw unknown();
    } catch (error) {
      if (part.bytes || error.status !== 404 || (await getHead(api, row.name)).token !== head.token) throw unknown();
    }
  }
  const event = await api.json("/api/events/" + encodeURIComponent(id));
  if (event.id !== id || event.name !== row.name || event.beforeCommit !== part.before_head) throw unknown();
  if (["failed","conflict"].includes(event.status))
    throw Object.assign(issue("EVENT_" + event.status.toUpperCase(), "原事件未成功"), { terminal: event.status });
  if (event.status !== "succeeded" || !part.event && event.result?.token !== head.token) throw unknown();
  return event.result;
}

function confirm(db, task, saved) {
  const { job, part, row } = task;
  const { token, commit, eventId } = saved;
  db.prepare("UPDATE work_parts SET event=?,actual=?,result_token=? WHERE id=? AND pos=?")
    .run(eventId, commit, token, job.id, part.pos);
  db.prepare("UPDATE work_spaces SET token=?,head=?,anchor=? WHERE space=?").run(token, commit, eventId, row.space);
  if (part.retain === 0) db.prepare("DELETE FROM work_base WHERE space=? AND entry=?").run(row.space, part.entry);
  else db.prepare("INSERT OR REPLACE INTO work_base VALUES(?,?,?)").run(row.space, part.entry, part.bytes);
  const complete = job.done + 1 === job.total;
  db.prepare(`UPDATE work_jobs SET state=?,done=done+1,attempts=0,code=NULL,due=0,deadline=0,claim=NULL,
    actual=?,result_token=?,event=? WHERE id=?`).run(complete ? "confirmed" : "queued",
      complete ? commit : null, complete ? token : null, complete ? eventId : null, job.id);
  // All parts stay recoverable until the entire group has a receipt.
  if (complete) db.prepare("UPDATE work_parts SET bytes=NULL WHERE id=?").run(job.id);
}

function failure(error, sending, query) {
  if (error.terminal) return error.terminal;
  if (query) return "uncertain";
  // EVENT_BUSY names the earlier operation that blocked this request.
  // Its result must never be accepted as our own receipt.
  if (error.code === "EVENT_BUSY" && error.status === 409) return "queued";
  if (sending && (error.eventId || error.uncertain)) return "uncertain";
  if (error.code === "LOCK_BUSY" || [423,429].includes(error.status)) return "queued";
  if (sending && (!error.status || error.status >= 500)) return "uncertain";
  if (error.status === 409 || error.status === 412) return "conflict";
  if (!sending && (network(error) || error.status >= 500)) return "queued";
  return "failed";
}

async function processPart(api, user, task) {
  const { row, job, part, query } = task;
  const owned = operation => transaction(user.home, db => {
    if (jobRow(db, job.id).claim !== task.claim) return;
    return operation(db);
  });
  let sending = false;
  let receipt;
  try {
    checkLogin(api);
    if (row.host && !api.scope) api = await scopedApi(api, row.host, row.incarnation);
    const head = await getHead(api, row.name);
    if (!head.permissions.edit) throw denied();
    if (head.token !== row.token && await versionEvent(api, row.name, row.head) !== row.anchor) throw denied();
    if (!query && head.token !== row.token) throw issue("VERSION_CONFLICT", "服务端基线已变化");
    checkLogin(api);
    if (!await owned(db => {
      const current = spaceRow(db, row.space);
      if (current.token !== row.token) throw issue("VERSION_CONFLICT", "工作副本基线已变化");
      db.prepare("UPDATE work_spaces SET auth=?,checked=?,expires=?,editable=1 WHERE space=?")
        .run(user.auth, Date.now(), Math.min(user.expires, Date.now() + lifetime), row.space);
      checkGrant(db, user, spaceRow(db, row.space), true);
      if (!query) {
        db.prepare("UPDATE work_parts SET baseline=?,before_head=? WHERE id=? AND pos=?")
          .run(row.token, row.head, job.id, part.pos);
        db.prepare("UPDATE work_jobs SET state='sending',deadline=? WHERE id=?").run(Date.now() + claimMs, job.id);
      }
      return true;
    })) return;
    sending = !query;
    const result = query ? await reconcile(api, row, part, head) : await write(api, row, part, owned);
    if (result?.name !== row.name || !result.commit || !result.token || !result.eventId ||
        result.token === row.token || part.event && result.eventId !== part.event) throw unknown();
    const accepted = await owned(db => {
      confirm(db, task, result);
      return true;
    });
    if (accepted && part.bytes) receipt = result;
  } catch (error) {
    const state = failure(error, sending, query);
    if ([401,403].includes(error.status) || error.status === 404 && !part.event) await revoke(user, row.space, error);
    const event = part.event ?? (state === "uncertain" ? error.eventId : null) ?? null;
    await owned(db => {
      if (event) db.prepare("UPDATE work_parts SET event=? WHERE id=? AND pos=?").run(event, job.id, part.pos);
      db.prepare(`UPDATE work_jobs SET state=?,code=?,event=?,attempts=attempts+1,due=?,claim=NULL,deadline=0 WHERE id=?`)
        .run(state, api.redact(String(error.code || "HTTP_" + (error.status || "UNKNOWN"))).slice(0, 120),
          event, Date.now() + backoff(job.attempts), job.id);
    });
  }
  // Publish the same revalidatable candidate as an ordinary upload. This
  // happens strictly after the receipt transaction and outside its retry path.
  if (receipt) {
    const file = { path: part.entry || undefined,
      bytes: Buffer.from(part.bytes.buffer, part.bytes.byteOffset, part.bytes.byteLength) };
    await seedUploads(api, row.name, receipt, [file]).catch(() => {
      receipt.cacheWarnings = [{ code: "CACHE_SEED_FAILED" }];
    });
    if (receipt.cacheWarnings?.length)
      await transaction(user.home, db => db.prepare(
        "UPDATE work_jobs SET code='CACHE_SEED_FAILED' WHERE id=? AND state='confirmed'"
      ).run(job.id));
  }
}

export async function drain(api, user, { all = false, concurrency = 2, limit = 32, force = false, stopped = () => false } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4 ||
      !Number.isInteger(limit) || limit < 1 || limit > 1000 || all && api !== root(api)) throw invalid("同步范围或并发数无效");
  let count = 0;
  const seen = new Set();
  async function consume() {
    while (count < limit && !stopped()) {
      checkLogin(api);
      const task = await transaction(user.home, db => {
        if (count >= limit) return;
        const item = claim(db, user, api, { all, concurrency, force, seen });
        if (item) { count++; seen.add(item.job.seq + "/" + item.part.pos); }
        return item;
      });
      if (!task) return;
      await processPart(api, user, task);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, consume));
  return { processed: count };
}
