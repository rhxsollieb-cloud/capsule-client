import { statfsSync } from "node:fs";

export const GB = 1_000_000_000;
export const contentLimits = Object.freeze({
  fileBytes: 16 * 1024 * 1024, streamBytes: 8 * 1024 ** 3, totalBytes: 100 * GB, entries: 1_000_000,
});

export function initializeBudget(db) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='content_budget'").get()) return;
  // The index lock serializes this one-time upgrade with older cache writers.
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE content_budget (
      id INTEGER PRIMARY KEY CHECK(id=1), max_bytes INTEGER NOT NULL, location TEXT,
      owner TEXT NOT NULL, used_bytes INTEGER NOT NULL, entries INTEGER NOT NULL,
      stamp TEXT, revision INTEGER NOT NULL
    );
    INSERT INTO content_budget SELECT 1, ${contentLimits.totalBytes}, NULL, lower(hex(randomblob(16))),
      coalesce(sum(size),0), count(*), NULL, 1 FROM content_cache;
    CREATE INDEX IF NOT EXISTS content_cache_lookup ON content_cache(server_url,name);
    CREATE TRIGGER content_size_insert AFTER INSERT ON content_cache BEGIN
      UPDATE content_budget SET used_bytes=used_bytes+NEW.size, entries=entries+1, revision=revision+1;
    END;
    CREATE TRIGGER content_size_delete AFTER DELETE ON content_cache BEGIN
      UPDATE content_budget SET used_bytes=used_bytes-OLD.size, entries=entries-1, revision=revision+1;
    END;
    CREATE TRIGGER content_size_update AFTER UPDATE OF size ON content_cache BEGIN
      UPDATE content_budget SET used_bytes=used_bytes+NEW.size-OLD.size, revision=revision+1;
    END;
    COMMIT;`);
}

export function budget(db) {
  const row = db.prepare("SELECT * FROM content_budget WHERE id=1").get();
  if (!row || ![row.max_bytes, row.used_bytes, row.entries].every(x => Number.isSafeInteger(x) && x >= 0)
    || !/^[0-9a-f]{32}$/.test(row.owner)) throw new Error("原件缓存配额登记无效");
  return row;
}

// Protect free space even when the configured limit is larger than the disk.
export function diskSpace(path) {
  const { bsize, bavail, blocks } = statfsSync(path);
  const freeBytes = Math.max(0, bsize * bavail);
  const reserveBytes = Math.min(10 * GB, Math.ceil(bsize * blocks * 0.10));
  return { freeBytes, reserveBytes };
}

// A full drive should not block ordinary network reads. Limit the work per
// attempted write and never count logical bytes as actually freed space.
export function relievePressure(db, { freeBytes, reserveBytes }, remove) {
  if (freeBytes >= reserveBytes) return;
  const rows = db.prepare("SELECT * FROM content_cache ORDER BY last_used,rowid LIMIT 64").all();
  if (!rows.length) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const drop = db.prepare("DELETE FROM content_cache WHERE cache_key=?");
    let remaining = reserveBytes - freeBytes;
    for (const row of rows) {
      remove(row);
      drop.run(row.cache_key);
      remaining -= row.size;
      if (remaining <= 0) break;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Index traversal and memory are bounded by the evicted rows, not the full cache.
export function trim(db, { totalBytes, entries, replaceKey, incoming = 0, remove }) {
  const policy = budget(db);
  const old = replaceKey && db.prepare("SELECT size FROM content_cache WHERE cache_key=?").get(replaceKey);
  let used = policy.used_bytes + incoming - (old?.size ?? 0);
  let count = policy.entries + (replaceKey && !old ? 1 : 0);
  let removed = 0, bytes = 0;
  const over = () => used > totalBytes || count > entries;
  if (over()) {
    const query = "SELECT * FROM content_cache WHERE cache_key<>? ORDER BY last_used,rowid";
    const oldest = db.prepare(remove ? query + " LIMIT 256" : query);
    const drop = db.prepare("DELETE FROM content_cache WHERE cache_key=?");
    // Finish each SELECT before deleting from its index on this connection.
    do {
      const rows = remove ? oldest.all(replaceKey ?? "") : oldest.iterate(replaceKey ?? "");
      if (remove && !rows.length) break;
      for (const row of rows) {
        if (remove) { remove(row); drop.run(row.cache_key); }
        used -= row.size;
        count--;
        removed++;
        bytes += row.size;
        if (!over()) break;
      }
    } while (remove && over());
    if (over()) throw new Error("原件缓存用量不一致，请核对索引");
  }
  return { removed, bytes };
}
