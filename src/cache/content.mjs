import { capsuleName, entryPath } from "../system/paths.mjs";
import { ContentCache, contentLimits, strongContentTag } from "./content-store.mjs";
import { matchesSyncedBlob, syncedBlob } from "./synced-content.mjs";
import { pageEntries } from "../../web/capsule-kinds.mjs";

const pagePaths = Object.values(pageEntries);

export function expectedContentToken(value) {
  if (value === undefined) return value;
  if (typeof value !== "string" || !value.length || value.length > 512
      || [...value].some((character) => { const code = character.codePointAt(0); return code < 32 || code >= 127 && code <= 159; }))
    throw Object.assign(new Error("原件version需为1至512字符且不含控制字符的版本标识"), { status: 400, code: "INVALID_CONTENT_VERSION" });
  return value;
}

export async function assertContentVersion(response, expectedToken) {
  if (expectedToken === undefined || response.headers.get("X-Capsule-Token") === expectedToken) return;
  try { await response.body?.cancel(); } catch { /* A failed body cannot satisfy the version guard. */ }
  throw Object.assign(new Error("原件版本已变化，请刷新正文后重试"), { status: 409, code: "CONTENT_VERSION_CHANGED" });
}

function tooLarge() { return Object.assign(new Error("原件超过本机缓冲上限，请流式下载查看"), { status: 413, code: "CONTENT_TOO_LARGE" }); }
function declaredSize(response) {
  const value = response.headers.get("Content-Length");
  if (value === null) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Object.assign(new Error("原件长度响应无效"), { status: 502, code: "INVALID_RESPONSE" });
  return Number(value);
}

export async function boundedBytes(response, maximum, signal) {
  if (!response.body) throw Object.assign(new Error("服务端未返回原件内容"), { status: 502 });
  if (Number(response.headers.get("Content-Length")) > maximum) {
    await response.body.cancel();
    throw tooLarge();
  }
  const reader = response.body.getReader(), chunks = [];
  const cancel = () => { reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  let size = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) { await reader.cancel(); throw tooLarge(); }
      chunks.push(Buffer.from(value));
    }
  } finally { signal?.removeEventListener("abort", cancel); reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}

function localResponse(response, bytes) {
  const headers = new Headers(response.headers);
  headers.delete("Content-Encoding"); headers.delete("Content-Range");
  headers.set("Content-Length", String(bytes.size ?? bytes.length));
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/octet-stream");
  return new Response(bytes, { status: 200, headers });
}

export async function revalidatedContent(api, name, entry, { maxBytes = contentLimits.fileBytes, allowStreaming = false, signal, expectedToken, refreshOnly = false, previewCommit } = {}) {
  signal?.throwIfAborted();
  expectedToken = expectedContentToken(expectedToken);
  name = capsuleName(name);
  if (entry !== undefined) entry = entryPath(entry);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > contentLimits.fileBytes) throw new Error("原件缓冲上限无效");
  // All scopes share the global LRU budget. Keys and locks include the
  // verified host identity. Git checkouts keep their own scope-specific home.
  const config = api.outer?.config ?? api.config;
  const cache = config?.home ? new ContentCache(config) : undefined;
  const identity = cache?.identity(name, entry, api.scope);
  const read = async () => {
    signal?.throwIfAborted();
    const path = api.path(name, "content", { entry });
    const deadline = AbortSignal.timeout(30 * 60 * 1000);
    const transfer = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let stored = identity;
    let existing = await cache?.read(identity, maxBytes, { signal, commit: previewCommit });
    // An entry may have been evicted while the writer waited for this lock.
    if (refreshOnly && !existing) return;
    if (cache && !existing && (entry === undefined || pagePaths.includes(entry))) {
      // A possible alias is only a candidate. The requested URL must confirm its ETag.
      for (const alias of entry === undefined ? pagePaths : [undefined]) {
        stored = cache.identity(name, alias, api.scope);
        existing = await cache.read(stored, maxBytes, { signal, commit: previewCommit, bindingKey: identity.key });
        if (existing) break;
      }
    }
    // Aliases only count after a successful validation of the requested URL
    // for this exact commit. Downloads and write refreshes always revalidate.
    if (previewCommit && existing?.verified && expectedToken === undefined && !refreshOnly) {
      const headers = { ETag: existing.etag, "X-Capsule-Commit": previewCommit };
      return { response: localResponse({ headers }, existing.bytes), cacheHit: true, cached: true };
    }
    // Scoped Git reuse requires a separate home bound by the scope client.
    const ownCheckout = !api.scope || (api.outer && api.config.home !== api.outer.config.home);
    if (ownCheckout && cache && allowStreaming) {
      const blob = await syncedBlob(api.config, name, entry, transfer);
      if (blob) {
        const head = await api.response(path, { method: "HEAD", signal: transfer });
        await assertContentVersion(head, expectedToken);
        if (existing && head.headers.get("ETag") === existing.etag) {
          if (previewCommit) await cache.bindVersion(identity, head, { signal, stored });
          return { response: localResponse(head, existing.bytes), cacheHit: true, cached: true };
        }
        if (await matchesSyncedBlob(blob, head.headers, transfer)) {
          if (previewCommit && blob.size <= maxBytes && head.headers.get("X-Capsule-Commit") === previewCommit) {
            const bytes = Buffer.from(await blob.arrayBuffer());
            const cached = await cache.publish(identity, bytes, head.headers.get("ETag"), { signal, commit: previewCommit });
            return { response: localResponse(head, bytes), cacheHit: true, cached };
          }
          return { response: localResponse(head, blob), cacheHit: true, cached: true };
        }
      }
    }
    const response = await api.response(path, {
      ...(existing ? { headers: { "If-None-Match": existing.etag } } : {}),
      signal: transfer,
    }, { allowNotModified: Boolean(existing) });
    if (signal?.aborted) { await response.body?.cancel(); signal.throwIfAborted(); }
    await assertContentVersion(response, expectedToken);
    if (response.status === 304) {
      if (!existing || response.headers.get("ETag") !== existing.etag) throw Object.assign(new Error("原件条件响应与缓存版本不一致"), { status: 502, code: "INVALID_RESPONSE" });
      if (previewCommit) await cache.bindVersion(identity, response, { signal, stored });
      return { response: localResponse(response, existing.bytes), cacheHit: true, cached: true };
    }
    let size;
    try { size = declaredSize(response); } catch (error) { await response.body?.cancel(); throw error; }
    if (size === undefined || size > maxBytes) {
      if (allowStreaming) return { response, cacheHit: false, cached: false };
      if (size > maxBytes) { await response.body?.cancel(); throw tooLarge(); }
    }
    const etag = response.headers.get("ETag");
    if (refreshOnly && !strongContentTag(etag)) {
      await response.body?.cancel();
      return cache.discard(identity, { signal });
    }
    if (allowStreaming && (!cache || !strongContentTag(etag))) return { response, cacheHit: false, cached: false };
    const bytes = await boundedBytes(response, maxBytes, signal);
    if (size !== undefined && bytes.length !== size) throw Object.assign(new Error("原件传输长度与响应不符"), { status: 502, code: "INVALID_RESPONSE" });
    signal?.throwIfAborted();
    const cached = Boolean(cache && strongContentTag(etag) && await cache.publish(identity, bytes, etag, { signal, commit: response.headers.get("X-Capsule-Commit") }));
    return { response: localResponse(response, bytes), cacheHit: false, cached };
  };
  if (!refreshOnly) return cache ? cache.entry(identity, read, { signal }) : read();
  return cache?.entry(identity, async () => {
    try { await read(); }
    catch (error) {
      if (error.status !== 404 && error.code !== "CONTENT_TOO_LARGE") throw error;
      await cache.discard(identity, { signal });
    }
  }, { signal });
}
