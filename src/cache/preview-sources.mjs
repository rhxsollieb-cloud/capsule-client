import { createHash } from "node:crypto";

// These bindings locate bytes. Authorization always comes from a fresh
// directory or search page for this specific account and commit.
function binding(key, commit, etag, size) {
  return createHash("sha256").update(JSON.stringify([key, commit, etag, size])).digest("hex");
}

function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS preview_sources(
    cache_key TEXT PRIMARY KEY, etag TEXT NOT NULL, size INTEGER NOT NULL, binding TEXT NOT NULL
  )`);
}

export function rememberSource(db, key, commit, { etag, size }) {
  if (!commit) return;
  schema(db);
  const result = db.prepare("INSERT OR REPLACE INTO preview_sources VALUES(?,?,?,?)")
    .run(key, etag, size, binding(key, commit, etag, size));
  if (result.lastInsertRowid > 100000)
    db.prepare("DELETE FROM preview_sources WHERE rowid<=?").run(result.lastInsertRowid - 100000);
}

export function matchesSource(db, row, commit, key = row.cache_key) {
  schema(db);
  const source = db.prepare("SELECT binding FROM preview_sources WHERE cache_key=?").get(key);
  return source?.binding === binding(key, commit, row.etag, row.size);
}
