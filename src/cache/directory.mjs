import { createHash } from "node:crypto";
import { withClientDatabase } from "../storage/database.mjs";

// A page is the unit of validation. Never reuse one account's locator for
// another, even when they currently see identical lists.
const digest = value => createHash("sha256").update(value).digest("hex");
const pageTag = payload => '"' + digest(payload + "\n") + '"';
const maxPageBytes = 128 * 1024;
const maxPages = 512;

function identity(api, url) {
  const { serverUrl, development, token } = api.config;
  const query = new URL(url, "http://localhost");
  // CLI and SDK callers may omit the server's default paging parameters.
  if (query.searchParams.get("offset") === "0") query.searchParams.delete("offset");
  if (query.searchParams.get("limit") === "30") query.searchParams.delete("limit");
  query.searchParams.sort();
  return digest(JSON.stringify([serverUrl, development?.url, api.scope?.prefix, api.scope?.incarnation,
    token, query.pathname, query.search]));
}

async function index(api, operation) {
  try {
    return await withClientDatabase(api.config.home, db => {
      db.exec(`CREATE TABLE IF NOT EXISTS directory_pages (
        cache_key TEXT PRIMARY KEY, etag TEXT NOT NULL, payload TEXT NOT NULL
      )`);
      return operation(db);
    });
  } catch (error) {
    // A full or temporarily unavailable disk must not take online browsing down.
    if (!["ERR_SQLITE_ERROR", "EACCES", "ENOSPC", "EROFS", "EPERM"].includes(error.code)) throw error;
    process.emitWarning("目录缓存暂不可用，本次使用服务端查询结果", { code: "DIRECTORY_CACHE_UNAVAILABLE" });
  }
}

async function read(api, key) {
  const row = await index(api, db => db.prepare("SELECT etag,payload FROM directory_pages WHERE cache_key=?").get(key));
  if (!row || typeof row.payload !== "string" || row.etag !== pageTag(row.payload)) return;
  return row;
}

async function store(api, key, etag, payload) {
  if (Buffer.byteLength(payload) > maxPageBytes) return;
  await index(api, db => {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT OR REPLACE INTO directory_pages(cache_key,etag,payload) VALUES (?,?,?)").run(key, etag, payload);
      db.prepare("DELETE FROM directory_pages WHERE rowid IN (SELECT rowid FROM directory_pages ORDER BY rowid DESC LIMIT -1 OFFSET ?)").run(maxPages);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
}

// Used only to choose which directory to request. The server must confirm
// that this exact path still exists and all of its ancestors are readable.
export async function positionHint(api, name) {
  if (!api.config?.home) return;
  const url = api.path(name, "positions", { limit: 1 });
  const row = await read(api, identity(api, url));
  if (!row) return;
  const first = JSON.parse(row.payload).items[0];
  if (first?.name === name && first.path.endsWith("/" + name)) return first.path;
}

export async function readDirectoryPage(api, url, { signal } = {}) {
  signal?.throwIfAborted();
  if (!api.config?.home || !api.response)
    return { page: await api.json(url, "GET", undefined, {}, { signal }), cacheHit: false };
  const key = identity(api, url);
  const existing = await read(api, key);
  const response = await api.response(url, {
    headers: existing ? { "If-None-Match": existing.etag } : {}, signal,
  }, { allowNotModified: !!existing });
  const tag = response.headers.get("ETag");
  if (response.status === 304) {
    if (!existing || tag !== existing.etag)
      throw Object.assign(new Error("目录条件响应与缓存版本不一致"), { status: 502, code: "INVALID_RESPONSE" });
    return { page: JSON.parse(existing.payload), cacheHit: true };
  }
  let page;
  try { page = await response.json(); }
  catch (cause) {
    signal?.throwIfAborted();
    throw Object.assign(new Error("服务端目录响应不是有效 JSON", { cause }), { status: 502, code: "INVALID_RESPONSE" });
  }
  if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0 ||
      !(page.nextOffset === null || Number.isSafeInteger(page.nextOffset) && page.nextOffset > 0))
    throw Object.assign(new Error("服务端目录分页格式无效"), { status: 502, code: "INVALID_RESPONSE" });
  const payload = JSON.stringify(page);
  // Older servers always send 200. Keep a local fingerprint for the path
  // hint, but always prefer the newly authorized page on a full response.
  const etag = pageTag(payload);
  if (tag && tag !== etag)
    throw Object.assign(new Error("服务端目录版本与分页内容不一致"), { status: 502, code: "INVALID_RESPONSE" });
  if (etag !== existing?.etag) await store(api, key, etag, payload);
  return { page, cacheHit: false };
}
