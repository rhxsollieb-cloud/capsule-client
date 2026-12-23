import { ContentCache, contentLimits, strongContentTag } from "./content-store.mjs";
import { revalidatedContent } from "./content.mjs";
import { readOriginal } from "../operations/original.mjs";

const changed = () => Object.assign(new Error("素材版本已变化，请刷新目录"), { status: 409, code: "CONTENT_VERSION_CHANGED" });
const invalidRange = () => Object.assign(new Error("原件读取范围无效"), { status: 416 });

function rangeBounds(range, size) {
  const parts = typeof range === "string" && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!parts || (!parts[1] && !parts[2]) || !parts.slice(1).every(value => Number.isSafeInteger(Number(value))))
    throw invalidRange();
  const start = parts[1] ? Number(parts[1]) : Math.max(size - Number(parts[2]), 0);
  const end = parts[1] && parts[2] ? Math.min(Number(parts[2]), size - 1) : size - 1;
  if (start > end) throw invalidRange();
  return { start, end };
}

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
  const hit = await cache.hotPreview(identity, { commit, signal }) ??
    (range !== undefined && await cache.read(identity, contentLimits.fileBytes, { signal, commit }));
  if (hit?.verified) {
    const size = hit.bytes.length;
    const headers = { ETag: hit.etag, "Content-Length": String(size), "Accept-Ranges": "bytes" };
    if (range === undefined) return new Response(hit.bytes, { headers });
    const { start, end } = rangeBounds(range, size);
    headers["Content-Length"] = String(end - start + 1);
    headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    return new Response(hit.bytes.subarray(start, end + 1), { status: 206, headers });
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
