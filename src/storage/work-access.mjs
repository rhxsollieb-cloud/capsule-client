import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { databasePath, withClientDatabase } from "./database.mjs";

export function grantKey({ serverUrl, connectionKey, token, development }) {
  return createHash("sha256").update(JSON.stringify([serverUrl, connectionKey, token, development?.root])).digest("hex");
}

// Polling an idle desktop must not create a workspace or revive a removed one.
export function hasWorkStore(home) {
  if (!home || !existsSync(databasePath(home))) return false;
  const db = new DatabaseSync(databasePath(home), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='work_schema'").get();
  } finally { db.close(); }
}

export function expireAccount(db, auth) {
  db.prepare("DELETE FROM work_accounts WHERE auth=?").run(auth);
  db.prepare("DELETE FROM work_hosts WHERE auth=?").run(auth);
  db.prepare("DELETE FROM work_directories WHERE auth=?").run(auth);
  db.prepare("UPDATE work_spaces SET checked=0, expires=0 WHERE auth=?").run(auth);
}

// A denial learned by a normal read or a session check must also reach
// independent workers. Missing individual attachments do not revoke a Cap.
export async function expireGrant(api, path, status) {
  const config = (api.outer ?? api).config;
  const cap = /^\/api\/capsules\/([^/?]+)(?:\?.*)?$/u.exec(path);
  const host = /^\/api\/scopes\/([^/?]+)$/u.exec(path);
  if (status !== 401 && !([403,404].includes(status) && (cap || host))) return;
  if (!config.home || !config.token || !existsSync(databasePath(config.home))) return;
  const auth = grantKey(config);
  await withClientDatabase(config.home, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='work_schema'").get()) return;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (status === 401) {
        expireAccount(db, auth);
      } else {
        const scope = host ? decodeURIComponent(host[1]) : api.scope?.name ?? "";
        if (host) db.prepare("DELETE FROM work_hosts WHERE auth=? AND host=?").run(auth, scope);
        db.prepare("DELETE FROM work_directories WHERE auth=? AND host=?").run(auth, scope);
        db.prepare("UPDATE work_spaces SET checked=0, expires=0 WHERE auth=? AND host=? AND (? OR name=?)")
          .run(auth, scope, +!!host, cap ? decodeURIComponent(cap[1]) : "");
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
}

// An online write outside work changed the remote baseline. Recheck on the
// next read, keeping queued changes, offline authorization and archives intact.
export async function markWorkChanged(api, { name, retired }) {
  const config = (api.outer ?? api).config;
  if (!name || !hasWorkStore(config.home)) return;
  await withClientDatabase(config.home, db => {
    const auth = grantKey(config);
    const host = api.scope?.name ?? "";
    db.prepare("UPDATE work_spaces SET checked=0,expires=CASE WHEN ? THEN 0 ELSE expires END WHERE auth=? AND host=? AND incarnation=? AND name=?")
      .run(+!!retired, auth, host, api.scope?.incarnation ?? "", name);
    if (host) db.prepare("DELETE FROM work_directories WHERE auth=? AND host=?").run(auth, host);
  });
}
