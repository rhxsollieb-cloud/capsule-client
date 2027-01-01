import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withClientDatabase } from "../storage/database.mjs";
import { matchesSource, rememberSource } from "./preview-sources.mjs";
import { withCacheLock } from "./lock.mjs";

import { budget, contentLimits, diskSpace, initializeBudget, relievePressure, trim } from "./content-budget.mjs";
import { cacheFiles, directoryStamp, invalidCache as invalid } from "./content-location.mjs";
import { fingerprint, hotContent } from "./content-hot.mjs";
import { historicHosts } from "./scope-identity.mjs";

export { contentLimits };
export const transferTimeout = 30 * 60 * 1000;
// Absolute paths cannot be requested as native capsule entries.
export const derivedEntry = "/derived";
export const strongContentTag = (value) => typeof value === "string" && /^"[a-f0-9]{40}(?:[a-f0-9]{24})?"$/.test(value);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function matchesContentTag(bytes, etag) {
  if (!strongContentTag(etag)) return false;
  return '"' + createHash(etag.length === 42 ? "sha1" : "sha256").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") + '"' === etag;
}

function directory(path) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
}

function schema(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS content_cache (
    cache_key TEXT PRIMARY KEY, server_url TEXT NOT NULL, name TEXT NOT NULL, entry TEXT NOT NULL,
    etag TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, file TEXT NOT NULL, last_used INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS content_cache_lru ON content_cache(last_used);
    CREATE INDEX IF NOT EXISTS content_cache_path ON content_cache(server_url,name,entry);
    CREATE INDEX IF NOT EXISTS content_cache_tag ON content_cache(server_url,etag);`);
}

function tick(database) {
  return Math.max(Date.now(), database.prepare("SELECT coalesce(max(last_used),0)+1 AS next FROM content_cache").get().next);
}

export class ContentCache {
  constructor(config, limits = contentLimits) {
    if (!Object.values(limits).every((value) => Number.isSafeInteger(value) && value > 0) || limits.fileBytes > limits.totalBytes) throw invalid();
    this.config = config; this.limits = limits;
    this.hot = hotContent(config);
    this.root = join(config.home, "content-cache");
    this.moving = join(this.root, "moving.lock");
    this.files = join(this.root, "files");
  }
  identity(name, entry, scope) {
    const origin = scope ? [this.config.serverUrl, scope.stableContent ? "library-v2" : scope.prefix, scope.incarnation]
      : [this.config.serverUrl];
    const key = hash(JSON.stringify([...origin, name, entry ?? null]));
    return { key, name, entry: entry ?? "", file: key + ".bin", ...(scope?.stableContent && { scope }) };
  }
  // Keep old files in place for running clients. Only new writes use v2.
  // Resolve legacy bytes under the index lock, never copy old authorizations.
  legacyKeys(db, identity, hosts = historicHosts(db, this.config.serverUrl, identity.scope.incarnation)) {
    const { name, entry, scope } = identity;
    const prefixes = [scope.prefix, ...Array.from(hosts, host => "/api/scopes/" + encodeURIComponent(host))];
    return new Set(prefixes.map(prefix => this.identity(name, entry || undefined, { prefix, incarnation: scope.incarnation }).key));
  }
  lookup(db, identity, { etag, sha256 } = {}) {
    const exact = db.prepare("SELECT * FROM content_cache WHERE cache_key=?").get(identity.key);
    const matches = row => (!etag || row.etag === etag) && (!sha256 || row.sha256 === sha256);
    if (!identity.scope || (exact && matches(exact))) return exact;
    const rows = db.prepare(`SELECT * FROM content_cache WHERE server_url=? AND name=? AND entry=?
      ORDER BY last_used DESC`).all(this.config.serverUrl, identity.name, identity.entry);
    if (!rows.length) return;
    const candidates = this.legacyKeys(db, identity);
    return rows.find(row => candidates.has(row.cache_key) && matches(row));
  }
  async prepare() { directory(this.root); directory(join(this.root, "files")); directory(join(this.root, "locks")); }
  async entry(identity, operation, { signal, onWait } = {}) {
    await this.prepare();
    return withCacheLock(join(this.root, "locks", identity.key + ".lock"), operation, { signal, onWait, timeoutMs: transferTimeout });
  }
  async exclusive(operation, { signal } = {}) {
    await this.prepare();
    return withCacheLock(join(this.root, "index.lock"), operation, { signal, pollMs: 5 });
  }
  // Only call inside exclusive(). Read the current location under the stable
  // lock, including for instances created before a cross-process migration.
  database(operation) {
    return withClientDatabase(this.config.home, database => {
      schema(database);
      initializeBudget(database);
      const policy = budget(database);
      this.files = cacheFiles(this.root, policy);
      const stamp = directoryStamp(this.files);
      if (policy.stamp !== stamp) this.recoverFiles(database);
      const result = operation(database);
      const next = directoryStamp(this.files);
      if (next !== policy.stamp) database.prepare("UPDATE content_budget SET stamp=?").run(next);
      return result;
    });
  }
  index(operation, { signal, fallback } = {}) {
    if (existsSync(this.moving)) return Promise.resolve(fallback);
    return this.exclusive(() => this.database(operation), { signal }).catch(error => {
      if (error.code === "CACHE_OFFLINE") return fallback;
      throw error;
    });
  }
  recoverFiles(database) {
    const registered = new Set();
    for (const row of database.prepare("SELECT * FROM content_cache").iterate()) {
      this.path(row);
      registered.add(row.file);
    }
    for (const entry of readdirSync(this.files, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink()) throw invalid();
      if (/^[a-f0-9]{64}\.bin$/.test(entry.name)) {
        if (!registered.delete(entry.name)) unlinkSync(join(this.files, entry.name));
      } else if (/^\.pending-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.name)) unlinkSync(join(this.files, entry.name));
      else throw invalid();
    }
    if (registered.size) {
      const drop = database.prepare("DELETE FROM content_cache WHERE cache_key=?");
      for (const file of registered) drop.run(file.slice(0, -4));
    }
  }
  path(row) {
    if (!/^[a-f0-9]{64}$/.test(row.cache_key) || row.file !== row.cache_key + ".bin" || !strongContentTag(row.etag)
      || !Number.isSafeInteger(row.size) || row.size < 0 || row.size > (this.limits.streamBytes ?? this.limits.fileBytes)
      || !/^[a-f0-9]{64}$/.test(row.sha256)) throw invalid();
    return join(this.files, row.file);
  }
  remove(row) {
    const file = this.path(row);
    this.hot.delete(file);
    try {
      const info = lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink()) throw invalid();
      unlinkSync(file);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  async entries(name, { signal, scope } = {}) {
    if (!existsSync(this.root)) return [];
    return this.index(database => {
      const entries = new Set();
      const hosts = scope?.stableContent && historicHosts(database, this.config.serverUrl, scope.incarnation);
      for (const row of database.prepare("SELECT cache_key, entry FROM content_cache WHERE server_url=? AND name=?")
        .iterate(this.config.serverUrl, name)) {
        const identity = this.identity(name, row.entry || undefined, scope);
        if (row.cache_key === identity.key || (hosts && this.legacyKeys(database, identity, hosts).has(row.cache_key)))
          entries.add(row.entry || undefined);
      }
      return [...entries];
    }, { signal, fallback: [] });
  }
  // Called under the entry lock. Never remove a file supplied by a caller.
  async discard(identity, { signal } = {}) {
    return this.index((database) => {
      const row = database.prepare("SELECT * FROM content_cache WHERE cache_key=?").get(identity.key);
      if (!row) return;
      if (row.server_url !== this.config.serverUrl || row.name !== identity.name || row.entry !== identity.entry) throw invalid();
      this.remove(row);
      database.prepare("DELETE FROM content_cache WHERE cache_key=?").run(identity.key);
    }, { signal });
  }
  // Only for a page-authorized version or a checked package pointer. Read
  // the current registration without a write lock and coalesce LRU touches.
  async hotPreview(identity, { commit, etag, sha256, signal, inspectStream }) {
    signal?.throwIfAborted();
    if ((!this.hot.size && !inspectStream) || (!commit && !etag && !sha256 && identity.entry !== derivedEntry) ||
        existsSync(this.moving)) return;
    try {
      return await withClientDatabase(this.config.home, db => {
        const row = this.lookup(db, identity, { etag, sha256 });
        if (!row || row.name !== identity.name || row.entry !== identity.entry || row.server_url !== this.config.serverUrl ||
            row.last_used < Date.now() - 15_000 || (etag && row.etag !== etag) || (sha256 && row.sha256 !== sha256)) return;
        this.files = cacheFiles(this.root, budget(db));
        const file = this.path(row);
        if (inspectStream && (sha256 || etag) && !commit && row.size > this.hot.maxEntrySize)
          return inspectStream(db, file, row);
        const hot = this.hot.get(file);
        if (!hot || hot.digest !== row.sha256 || hot.etag !== row.etag || hot.bytes.length !== row.size ||
            (commit && !matchesSource(db, row, commit, identity.key))) return;
        const info = lstatSync(file, { bigint: true });
        if (info.isFile() && !info.isSymbolicLink() && hot.stamp === fingerprint(info))
          return { bytes: Buffer.from(hot.bytes), etag: row.etag, verified: true };
      });
    } catch (error) {
      if (!["ENOENT", "CACHE_OFFLINE", "ERR_SQLITE_ERROR"].includes(error.code)) throw error;
    }
  }
  async read(identity, maximum, { signal, commit, bindingKey = identity.key, sha256 } = {}) {
    return this.index((database) => {
      const row = this.lookup(database, identity, { sha256 });
      if (!row) return undefined;
      const file = this.path(row);
      if (row.server_url !== this.config.serverUrl || row.name !== identity.name || row.entry !== identity.entry) throw invalid();
      if (row.size > this.limits.fileBytes || row.size > maximum || (sha256 && row.sha256 !== sha256)) return undefined;
      let bytes, stamp, fromMemory = false;
      try {
        const info = lstatSync(file, { bigint: true });
        stamp = fingerprint(info);
        if (!info.isFile() || info.isSymbolicLink()) throw invalid();
        const hot = this.hot.get(file);
        if (hot?.stamp === stamp && hot.digest === row.sha256 && hot.etag === row.etag) {
          bytes = Buffer.from(hot.bytes);
          fromMemory = true;
        } else if (info.size === BigInt(row.size)) {
          const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            const actual = fstatSync(fd, { bigint: true });
            if (!actual.isFile() || actual.dev !== info.dev || actual.ino !== info.ino) throw invalid();
            if (actual.size === BigInt(row.size)) {
              const bounded = Buffer.alloc(row.size + 1);
              let offset = 0, count;
              while (offset < bounded.length && (count = readSync(fd, bounded, offset, bounded.length - offset, null))) offset += count;
              bytes = bounded.subarray(0, offset);
            }
          } finally { closeSync(fd); }
        }
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      if (!bytes || bytes.length !== row.size || (!fromMemory && (hash(bytes) !== row.sha256 || !matchesContentTag(bytes, row.etag)))) {
        this.remove(row); database.prepare("DELETE FROM content_cache WHERE cache_key=?").run(row.cache_key);
        return undefined;
      }
      if (bytes.length <= this.hot.maxEntrySize && this.hot.peek(file)?.stamp !== stamp)
        this.hot.set(file, { stamp, digest: row.sha256, etag: row.etag, bytes: Buffer.from(bytes) });
      this.touch(database, { key: row.cache_key });
      return { bytes, etag: row.etag, ...(commit ? { verified: matchesSource(database, row, commit, bindingKey) } : {}) };
    }, { signal });
  }
  touch(database, identity) {
    database.prepare("UPDATE content_cache SET last_used=? WHERE cache_key=?").run(tick(database), identity.key);
  }
  // An older file may first become associated with a commit on a 304.
  async bindVersion(identity, response, { signal, stored = identity } = {}) {
    const commit = response.headers.get("X-Capsule-Commit");
    if (!commit) return;
    await this.index(db => {
      const row = this.lookup(db, stored, { etag: response.headers.get("ETag") });
      if (row && row.etag === response.headers.get("ETag") && !matchesSource(db, row, commit, identity.key))
        rememberSource(db, identity.key, commit, row);
    }, { signal });
  }
  capacity(database) {
    return this.limits === contentLimits ? budget(database).max_bytes : this.limits.totalBytes;
  }
  // Both writers call this under the index lock, after verifying the temporary
  // file's length and digests. Only the buffered writer can warm the byte LRU.
  install(database, identity, temporary, { size, sha256, etag, commit, bytes }) {
    const totalBytes = this.capacity(database);
    if (!totalBytes || size > totalBytes) return false;
    const destination = this.path({ cache_key: identity.key, file: identity.file, size, sha256, etag });
    if (existsSync(destination)) {
      const info = lstatSync(destination);
      if (!info.isFile() || info.isSymbolicLink()) throw invalid();
    }
    let hot;
    database.exec("BEGIN IMMEDIATE");
    try {
      trim(database, { totalBytes, entries: this.limits.entries, replaceKey: identity.key,
        incoming: size, remove: row => this.remove(row) });
      this.hot.delete(destination);
      renameSync(temporary, destination);
      database.prepare(`INSERT INTO content_cache VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET
        etag=excluded.etag,size=excluded.size,sha256=excluded.sha256,file=excluded.file,last_used=excluded.last_used`)
        .run(identity.key, this.config.serverUrl, identity.name, identity.entry, etag, size, sha256, identity.file, tick(database));
      rememberSource(database, identity.key, commit, { etag, size });
      if (bytes && size <= this.hot.maxEntrySize)
        hot = { stamp: fingerprint(lstatSync(destination, { bigint: true })), digest: sha256, etag, bytes: Buffer.from(bytes) };
      database.exec("COMMIT");
    } catch (error) { database.exec("ROLLBACK"); throw error; }
    if (hot) this.hot.set(destination, hot);
    return true;
  }
  async publish(identity, bytes, etag, { signal, commit } = {}) {
    signal?.throwIfAborted();
    if (!Buffer.isBuffer(bytes) || bytes.length > this.limits.fileBytes || !strongContentTag(etag)) return false;
    if (!matchesContentTag(bytes, etag)) throw Object.assign(new Error("原件字节与服务端ETag不符，缓存未发布"), { status: 502, code: "CONTENT_INTEGRITY" });
    return this.index((database) => {
      const totalBytes = this.capacity(database);
      if (!totalBytes || bytes.length > totalBytes) return false;
      const { freeBytes, reserveBytes } = diskSpace(this.files);
      if (bytes.length + reserveBytes > freeBytes) {
        relievePressure(database, { freeBytes, reserveBytes }, row => this.remove(row));
        return false;
      }
      const temporary = join(this.files, ".pending-" + randomUUID());
      let fd;
      try {
        fd = openSync(temporary, "wx", 0o600); writeFileSync(fd, bytes); fsyncSync(fd); closeSync(fd); fd = undefined;
        return this.install(database, identity, temporary, { size: bytes.length, sha256: hash(bytes), etag, commit, bytes });
      } finally { if (fd !== undefined) closeSync(fd); if (existsSync(temporary)) unlinkSync(temporary); }
    }, { signal, fallback: false });
  }
}
