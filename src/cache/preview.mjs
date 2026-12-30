import { localRange, rangeBounds } from "./content-range.mjs";
import { rangeCandidate } from "./content-stream.mjs";
import { ContentCache, contentLimits, strongContentTag } from "./content-store.mjs";
import { revalidatedContent } from "./content.mjs";
import { readOriginal } from "../operations/original.mjs";

const changed = () => Object.assign(new Error("素材版本已变化，请刷新目录"), { status: 409, code: "CONTENT_VERSION_CHANGED" });
function validRange(headers, range) {
  const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get("Content-Range"));
  if (!parts || !Number.isSafeInteger(Number(parts[3]))) return false;
  const { start, end } = rangeBounds(range, Number(parts[3]));
  return start === Number(parts[1]) && end === Number(parts[2]) &&
    headers.get("Content-Length") === String(end - start + 1);
}

// Only use an exact commit from an authorized page. For a range, reuse a
// complete local original or request exactly that range, never a larger block.
export async function previewContent(api, name, entry, { commit, range, signal }) {
  let response;
  const cache = new ContentCache(api.outer?.config ?? api.config);
  const identity = cache.identity(name, entry, api.scope);
  let hit = await cache.hotPreview(identity, { commit, signal }) ??
    (range !== undefined && await cache.read(identity, contentLimits.fileBytes, { signal, commit }));
  if (range !== undefined && !hit)
    hit = await rangeCandidate(cache, identity, { signal, previewCommit: commit, minimum: contentLimits.fileBytes + 1 });
  if (hit?.verified) {
    if (range !== undefined) return localRange(hit, range);
    const headers = { ETag: hit.etag, "Content-Length": String(hit.bytes.length), "Accept-Ranges": "bytes" };
    return new Response(hit.bytes, { headers });
  }
  if (range !== undefined) {
    rangeBounds(range, Number.MAX_SAFE_INTEGER);
    response = await readOriginal(api, { method: "GET", headers: { range } }, { name, entry, signal });
  } else {
    ({ response } = await revalidatedContent(api, name, entry, { signal, allowStreaming: true, previewCommit: commit }));
  }
  try {
    const raw = response.headers;
    if (raw.get("X-Capsule-Commit") !== commit || !strongContentTag(raw.get("ETag"))) throw changed();
    const length = raw.get("Content-Length");
    if (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) ||
        (range !== undefined ? response.status !== 206 || !validRange(raw, range) : response.status !== 200))
      throw Object.assign(new Error("预览响应长度或范围无效"), { status: 502, code: "INVALID_RESPONSE" });
    const headers = { ETag: raw.get("ETag"), "Content-Length": length, "Accept-Ranges": "bytes" };
    if (range !== undefined) headers["Content-Range"] = raw.get("Content-Range");
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    await response.body?.cancel();
    throw error;
  }
}
