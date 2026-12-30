import { readScope, scopedApi } from "../api/scope.mjs";
import { capsuleName } from "../system/paths.mjs";
import { denied, first, invalid, issue, key, spaceRow, stale, transaction } from "./store.mjs";

const lifetime = 12 * 60 * 60 * 1000;
export const recent = 60000;
export const network = error => error.code === "NETWORK_ERROR" || error.name === "TimeoutError";
export const root = api => api.outer ?? api;

export function checkLogin(api) {
  const config = root(api).config;
  if (config.development) return;
  if (!config.token || config.sessionExpiresAt && !(Date.parse(config.sessionExpiresAt) > Date.now()) ||
      config.sessionCurrent && !config.sessionCurrent()) throw denied();
}

export async function identity(api, { cachedOnly = false } = {}) {
  checkLogin(api);
  const outer = root(api);
  const { home, serverUrl, connectionKey, token, sessionExpiresAt, development } = outer.config;
  const auth = key(serverUrl, connectionKey, token, development?.root);
  const previous = await transaction(home, db =>
    db.prepare("SELECT * FROM work_accounts WHERE auth=? AND expires>?").get(auth, Date.now()), false);
  if (previous) return { ...previous, home };
  if (cachedOnly) return;
  const { principal } = development ? { principal: { id: "development" } } : await outer.json("/api/access/me");
  if (!principal?.id) throw denied();
  const expires = Math.min(...[sessionExpiresAt, principal.expiresAt].filter(Boolean).map(Date.parse),
    token && !sessionExpiresAt && !principal.expiresAt ? Date.now() + lifetime : Number.MAX_SAFE_INTEGER);
  if (!(expires > Date.now())) throw denied();
  const owner = key(serverUrl, connectionKey, development?.root, principal.id);
  checkLogin(api);
  await transaction(home, db => db.prepare("INSERT OR REPLACE INTO work_accounts VALUES(?,?,?)").run(auth, owner, expires));
  return { auth, home, owner, expires };
}

export async function workScope(outer, name, expected, fresh = false) {
  name = capsuleName(name);
  const { home, auth } = await identity(outer);
  const prior = await transaction(home, db =>
    db.prepare("SELECT incarnation FROM work_hosts WHERE auth=? AND host=?").get(auth, name), false);
  if (prior && expected && expected !== prior.incarnation && !fresh) throw denied();
  let incarnation = prior?.incarnation;
  if (!incarnation || fresh) {
    try {
      ({ incarnation } = await readScope(outer, name, expected));
    } catch (error) {
      if (!network(error) || !prior) {
        if ([401,403,404,409].includes(error.status))
          await transaction(home, db => db.prepare("UPDATE work_spaces SET expires=0,checked=0 WHERE auth=? AND host=?").run(auth, name));
        throw error;
      }
    }
    await transaction(home, db => {
      db.prepare("UPDATE work_spaces SET expires=0,checked=0 WHERE auth=? AND host=? AND incarnation<>?").run(auth, name, incarnation);
      db.prepare("INSERT OR REPLACE INTO work_hosts VALUES(?,?,?)").run(auth, name, incarnation);
    });
  }
  return scopedApi(outer, name, incarnation);
}

export function target(api, user, { name, project }) {
  name = capsuleName(name);
  project ??= name;
  if (typeof project !== "string" || !project.trim() || project.length > 256 || project.includes("\0")) throw invalid("工程标识无效");
  const { name: host = "", incarnation = "" } = api.scope ?? {};
  return { ...user, host, incarnation, project, name, space: key(user.owner, host, incarnation, project, name) };
}

export function checkGrant(db, user, row, edit = false) {
  if (!row || row.owner !== user.owner || row.auth !== user.auth || row.expires <= Date.now() || edit && !row.editable ||
      !db.prepare("SELECT 1 FROM work_accounts WHERE auth=? AND owner=? AND expires>?").get(user.auth, user.owner, Date.now()))
    throw denied();
  return row;
}

export async function revoke(user, space, error) {
  if (![401,403,404,409].includes(error.status)) return;
  await transaction(user.home, db => {
    if (error.status === 401) {
      db.prepare("DELETE FROM work_hosts WHERE auth=?").run(user.auth);
      db.prepare("DELETE FROM work_accounts WHERE auth=?").run(user.auth);
      db.prepare("UPDATE work_spaces SET expires=0,checked=0 WHERE auth=?").run(user.auth);
    } else db.prepare("UPDATE work_spaces SET expires=0,checked=0 WHERE space=? AND owner=?").run(space, user.owner);
  });
}

export async function getHead(api, name) {
  const head = await api.json(api.path(name));
  if (!head?.permissions?.read || head.name !== name || !head.token || !head.commit) throw denied();
  return head;
}

// The v3 public head has no incarnation. The event of an existing historical
// version distinguishes a remote edit from deletion followed by name reuse.
export async function versionEvent(api, name, commit) {
  const value = await api.json(api.path(name, "", { commit }));
  if (value.name !== name || value.commit !== commit || !value.eventId) throw denied();
  return value.eventId;
}

export async function authorize(api, user, input, { fresh = false, online = false } = {}) {
  checkLogin(api);
  const t = target(api, user, input);
  const now = Date.now();
  const prior = await transaction(t.home, db => spaceRow(db, t.space), false);
  const reusable = prior?.auth === t.auth && prior.expires > now;
  if (!online && !fresh && reusable && now >= prior.checked && now - prior.checked < recent) return prior;
  let head, anchor;
  try {
    head = await getHead(api, t.name);
    anchor = head.token === prior?.token ? prior.anchor : await versionEvent(api, t.name, head.commit);
    if (prior && head.token !== prior.token && await versionEvent(api, t.name, prior.head) !== prior.anchor)
      throw issue("WORK_REPLACED", "原胶囊已被替换，原工作副本已隔离");
  } catch (error) {
    if (network(error) && reusable && !online) return prior;
    await revoke(user, t.space, error);
    throw error;
  }
  checkLogin(api);
  return transaction(t.home, db => {
    const current = spaceRow(db, t.space);
    if (current?.token !== prior?.token) throw stale();
    const dirty = current && first(db, t.space);
    const expires = Math.min(t.expires, now + lifetime);
    if (dirty || prior?.token === head.token) {
      db.prepare("UPDATE work_spaces SET auth=?,editable=?,checked=?,expires=? WHERE space=?")
        .run(t.auth, +!!head.permissions.edit, now, expires, t.space);
    } else {
      db.prepare("DELETE FROM work_base WHERE space=?").run(t.space);
      db.prepare("INSERT OR REPLACE INTO work_spaces VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(t.space, t.owner, t.auth, t.host, t.incarnation, t.project, t.name, head.kind,
          head.commit, head.token, anchor, head.commit, +!!head.permissions.edit, now, expires);
    }
    return checkGrant(db, t, spaceRow(db, t.space));
  });
}
