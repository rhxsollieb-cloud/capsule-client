import { createHash } from "node:crypto";
import { withClientDatabase } from "../storage/database.mjs";

export const digest = value => createHash("sha256").update(value).digest("hex");
export const key = (...fields) => digest(JSON.stringify(fields));
export const issue = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
export const invalid = message => issue("WORK_INPUT", message, 400);
export const stale = () => issue("WORK_CHANGED", "工作副本已更新，请重读并合并");
export const denied = () => issue("WORK_ACCESS", "工作副本授权失效，请重新登录并在线核对权限", 403);
export const active = "state NOT IN ('confirmed','merged','discarded')";
export const latest = (db, space) => db.prepare(`SELECT * FROM work_jobs WHERE space=? AND ${active} ORDER BY seq DESC LIMIT 1`).get(space);
export const first = (db, space) => db.prepare(`SELECT * FROM work_jobs WHERE space=? AND ${active} ORDER BY seq LIMIT 1`).get(space);
export const spaceRow = (db, id) => db.prepare("SELECT * FROM work_spaces WHERE space=?").get(id);
export const jobRow = (db, id) => db.prepare("SELECT * FROM work_jobs WHERE id=?").get(id);

// Keep the v3 cache and run schema readable by earlier clients. The namespace
// below is additive. Every callback is synchronous and never spans a fetch.
export function transaction(home, operation, write = true) {
  return withClientDatabase(home, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='work_schema'").get()) {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS work_accounts (
          auth TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL, principal TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS work_hosts (
          auth TEXT, host TEXT, incarnation TEXT NOT NULL, checked INTEGER NOT NULL, PRIMARY KEY(auth,host)
        );
        CREATE TABLE IF NOT EXISTS work_directories (
          auth TEXT, host TEXT, page TEXT, expires INTEGER, body TEXT, PRIMARY KEY(auth,page)
        );
        CREATE TABLE IF NOT EXISTS work_spaces (
          space TEXT PRIMARY KEY, owner TEXT NOT NULL, auth TEXT NOT NULL,
          host TEXT NOT NULL, incarnation TEXT NOT NULL, project TEXT NOT NULL, name TEXT NOT NULL,
          kind TEXT NOT NULL, head TEXT NOT NULL, token TEXT NOT NULL, anchor TEXT NOT NULL,
          revision TEXT NOT NULL, editable INTEGER NOT NULL, checked INTEGER NOT NULL,
          expires INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS work_account_spaces ON work_spaces(owner,host,incarnation);
        CREATE TABLE IF NOT EXISTS work_base (
          space TEXT, entry TEXT, bytes BLOB, PRIMARY KEY(space,entry)
        );
        CREATE TABLE IF NOT EXISTS work_jobs (
          seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, space TEXT NOT NULL,
          fingerprint TEXT NOT NULL, previous TEXT NOT NULL, initial_token TEXT NOT NULL, initial_head TEXT NOT NULL, merge_key TEXT,
          state TEXT NOT NULL, successor TEXT, created INTEGER NOT NULL,
          total INTEGER NOT NULL, done INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0,
          due INTEGER DEFAULT 0, claim TEXT, deadline INTEGER DEFAULT 0,
          code TEXT, event TEXT, actual TEXT, result_token TEXT
        );
        CREATE INDEX IF NOT EXISTS work_order ON work_jobs(space,seq) WHERE ${active};
        CREATE INDEX IF NOT EXISTS work_due ON work_jobs(due) WHERE ${active};
        CREATE TABLE IF NOT EXISTS work_parts (
          id TEXT, pos INTEGER, entry TEXT NOT NULL, bytes BLOB,
          baseline TEXT, before_head TEXT, event TEXT, actual TEXT, result_token TEXT,
          retain INTEGER NOT NULL DEFAULT 1,
          PRIMARY KEY(id,pos)
        );
        CREATE TABLE IF NOT EXISTS work_deps (id TEXT, needs TEXT, PRIMARY KEY(id,needs));
        CREATE INDEX IF NOT EXISTS work_needed ON work_deps(needs);
        CREATE TABLE IF NOT EXISTS work_schema (version INTEGER PRIMARY KEY);
        INSERT OR IGNORE INTO work_schema VALUES(1);
        COMMIT;`);
    }
    if (db.prepare("SELECT version FROM work_schema").get()?.version !== 1)
      throw issue("WORK_VERSION", "工作副本格式不兼容，请使用匹配的客户端");
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      // Upgrade under the writer lock. Previously queued originals stay pinned.
      if (write && !db.prepare("SELECT 1 FROM pragma_table_info('work_parts') WHERE name='retain'").get())
        db.exec("ALTER TABLE work_parts ADD COLUMN retain INTEGER NOT NULL DEFAULT 1");
      const result = operation(db);
      if (result?.then) throw new TypeError("工作副本事务必须同步完成");
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
}
