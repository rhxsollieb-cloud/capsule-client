import { ContentCache } from "../cache/content-store.mjs";
import { rangeCandidate } from "../cache/content-stream.mjs";
import { localRange } from "../cache/content-range.mjs";
import { assertContentVersion, revalidatedContent } from "../cache/content.mjs";

// Range and browser validators go directly to the authority, without a full-file prefetch.
export async function readOriginal(api, request, { name, entry, expectedToken, signal, cache = true }) {
  const conditionals = Object.fromEntries(["range", "if-range", "if-match", "if-none-match"]
    .filter((header) => request.headers[header] !== undefined).map((header) => [header, request.headers[header]]));
  const config = api.outer?.config ?? api.config;
  if (cache && request.method === "GET" && conditionals.range && Object.keys(conditionals).length === 1 && config?.home) {
    const cache = new ContentCache(config);
    const identity = cache.identity(name, entry, api.scope);
    const hit = await rangeCandidate(cache, identity, { signal });
    if (hit) {
      const head = await api.response(api.path(name, "content", { entry }), { method: "HEAD", signal });
      await assertContentVersion(head, expectedToken);
      if (head.headers.get("ETag") === hit.etag &&
          head.headers.get("Content-Length") === String(hit.bytes?.length ?? hit.size)) {
        await cache.bindVersion(identity, head, { signal });
        return localRange(hit, conditionals.range, head.headers);
      }
    }
  }
  const source = !cache || request.method === "HEAD" || Object.keys(conditionals).length
    ? await api.response(api.path(name, "content", { entry }), {
      method: request.method, headers: conditionals, signal,
    }, { allowNotModified: Boolean(request.headers["if-none-match"]) })
    : (await revalidatedContent(api, name, entry, { allowStreaming: true, signal, expectedToken })).response;
  await assertContentVersion(source, expectedToken);
  if (!source.body && source.status !== 304 && request.method !== "HEAD") throw Object.assign(new Error("原件内容为空"), { status: 502 });
  return source;
}
