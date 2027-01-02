import { openAsBlob } from "node:fs";
import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { assertContentVersion, expectedContentToken } from "../cache/content.mjs";
import { checkoutCandidate, matchesSyncedBlob } from "../cache/synced-content.mjs";
import { ContentCache, strongContentTag, transferTimeout } from "../cache/content-store.mjs";
import { withTaggedStream } from "../cache/content-stream.mjs";
import { readOriginal } from "../operations/original.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { withSkillApi } from "./remote.mjs";

export async function readCachedOriginal(api, name, entry, { expectedToken, signal, onProgress, localFile }, consume) {
  onProgress?.({ phase: "authorize" });
  const head = await readOriginal(api, { method: "HEAD", headers: {} }, { name, entry, expectedToken, signal });
  const etag = head.headers.get("ETag");
  const commit = head.headers.get("X-Capsule-Commit");
  const token = head.headers.get("X-Capsule-Token");
  const cache = new ContentCache(api.outer?.config ?? api.config);
  const identity = cache.identity(name, entry, api.scope);
  const length = head.headers.get("Content-Length");
  const size = length === null ? undefined : Number(length);
  // Preserve ordinary streaming for legacy servers and objects beyond
  // the persistent cache limit. No hit is reported without a strong tag.
  if (!strongContentTag(etag) || !commit || size > cache.limits.streamBytes) {
    const response = await readOriginal(api, { method: "GET", headers: {} },
      { name, entry, signal, expectedToken: token ?? expectedToken });
    try { return await consume(response); }
    finally { if (!response.body.locked) await response.body?.cancel().catch(() => {}); }
  }
  let source = "cache";
  async function load() {
    const blob = await checkoutCandidate(api, name, entry, signal);
    if (blob && await matchesSyncedBlob(blob, head.headers, signal)) {
      source = "checkout";
      return new Response(blob, { headers: head.headers });
    }
    if (localFile !== undefined) {
      if (typeof localFile !== "string" || !isAbsolute(localFile)) throw new TypeError("本机候选需要绝对路径");
      const info = await lstat(localFile).catch(error => { if (error.code !== "ENOENT") throw error; });
      if (info?.isFile() && info.nlink === 1 && info.size === size) {
        onProgress?.({ phase: "verify", size });
        const candidate = await openAsBlob(localFile);
        if (await matchesSyncedBlob(candidate, head.headers, signal)) {
          source = "local";
          return new Response(candidate, { headers: head.headers });
        }
      }
    }
    source = "network";
    const timeout = AbortSignal.timeout(transferTimeout);
    const response = await api.response(api.path(name, "content", { entry }), {
      headers: { "If-Match": etag }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    await assertContentVersion(response, token ?? expectedToken);
    if (response.headers.get("X-Capsule-Commit") !== commit) {
      await response.body?.cancel();
      throw Object.assign(new Error("原件提交已变化，请重新核对"), { status: 409, code: "CONTENT_VERSION_CHANGED" });
    }
    if (!onProgress || !response.body) return response;
    let received = 0;
    const body = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        received += chunk.byteLength;
        onProgress({ phase: "download", received, size });
        controller.enqueue(chunk);
      },
      flush() { onProgress({ phase: "verify", received, size }); },
    }));
    return new Response(body, { status: response.status, headers: response.headers });
  }
  const onWait = () => onProgress?.({ phase: "waiting", size });
  return withTaggedStream(cache, identity, { etag, size, scope: api.scope, signal, commit, load, onWait }, (response, { retained, copyTo }) => {
    if (token) response.headers.set("X-Capsule-Token", token);
    onProgress?.({ phase: "ready", source, size });
    return consume(response, { cacheHit: source !== "network", retained, source, copyTo });
  });
}

// Keep the local development server alive until the consumer finishes.
// A range is never expanded into a whole-file download for cache population.
export function withSkillContentStream(name, entry, options, consume) {
  return withSkillApi(process.env, options, contentReader(name, entry, options, consume));
}

export function contentReader(name, entry, options, consume) {
  name = capsuleName(name);
  if (entry !== undefined) entry = entryPath(entry);
  const expectedToken = expectedContentToken(options.expectedToken);
  const { range, signal, cacheStream, onProgress, localFile } = options;
  if (cacheStream && (range !== undefined || !expectedToken)) throw new TypeError("原件缓存需指定 expectedToken 且不支持分段读取");
  if (range !== undefined && (typeof range !== "string" || !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)))
    throw Object.assign(new Error("只支持单一字节范围"), { status: 416 });
  if (typeof consume !== "function") throw new TypeError("原件读取需要流处理函数");
  return async api => {
    if (range === undefined && cacheStream !== false)
      return readCachedOriginal(api, name, entry, { expectedToken, signal, onProgress, localFile }, consume);
    const response = await readOriginal(api, { method: "GET", headers: { range } },
      { name, entry, expectedToken, signal, cache: cacheStream !== false });
    try {
      if (range && response.status !== 206)
        throw Object.assign(new Error("服务端未确认原件读取范围"), { status: 502, code: "INVALID_RESPONSE" });
      return await consume(response);
    } finally {
      if (!response.body.locked) await response.body.cancel().catch(() => {});
    }
  };
}
