import { createHash, randomBytes } from "node:crypto";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { LRUCache } from "lru-cache";
import { mediaType } from "../operations/media-types.mjs";
import { browserReadSignal } from "../ui/read-signal.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { stale } from "./preview-pages.mjs";
import { strongContentTag } from "../cache/content-store.mjs";

const extraTypes = new Map([
  [".bmp", "image/bmp"], [".m4v", "video/mp4"], [".aac", "audio/aac"], [".opus", "audio/ogg"],
  [".flac", "audio/flac"], [".aif", "audio/aiff"], [".aiff", "audio/aiff"], [".amr", "audio/amr"], [".wma", "audio/x-ms-wma"],
]);

// Relative routes live under the Skill's existing private loopback prefix.
// Only registered opaque identifiers are accepted, never paths from a URL.
export function previewRoutes(session) {
  const routes = new LRUCache({ max: 4096 });
  let nonce = randomBytes(32);
  async function previewUrl(name, { entry, commit, thumbnail, signal } = {}) {
    signal?.throwIfAborted();
    name = capsuleName(name);
    if (entry !== undefined) entry = entryPath(entry);
    if (thumbnail) thumbnail = { root: thumbnail.root, entry: entryPath(thumbnail.entry) };
    const file = thumbnail?.entry ?? entry ?? name;
    const type = mediaType(file) ?? extraTypes.get(extname(file).toLowerCase());
    if (!/^(image|video|audio)\//.test(type)) throw Object.assign(new Error("不支持此预览格式"), { status: 415 });
    const current = await session.resolve(name, { commit, signal });
    if (commit !== undefined && commit !== current) throw stale();
    const id = createHash("sha256").update(nonce).update(JSON.stringify([
      name, entry, current, thumbnail, thumbnail && process.env.CAPSULE_SKILL_COMMIT,
    ])).digest("hex");
    const path = "media/" + id;
    routes.set(path, { name, entry, commit: current, thumbnail, type });
    return path;
  }

  async function servePreview(request, response, path) {
    const target = routes.get(path);
    response.setHeader("Cache-Control", "private, no-store");
    if (request.method !== "GET" || !target) return response.writeHead(404).end();
    const { name, entry, type, commit, thumbnail } = target;
    const read = browserReadSignal(request, response);
    const { signal } = read;
    try {
      const range = thumbnail ? undefined : request.headers.range;
      await session.withPreview(name, entry, { commit, thumbnail, range, signal }, async source => {
        const headers = {
          "Content-Type": type, "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer",
        };
        // Only the current authorized representation can validate a browser copy.
        const tag = source.headers.get("ETag");
        if (!range && source.status === 200 && strongContentTag(tag)) {
          headers["Cache-Control"] = "private, no-cache, must-revalidate";
          headers.ETag = tag;
          if (request.headers["if-none-match"] === tag) {
            await source.body?.cancel();
            return response.writeHead(304, headers).end();
          }
        }
        for (const key of ["accept-ranges", "content-length", "content-range"]) {
          if (source.headers.has(key)) headers[key] = source.headers.get(key);
        }
        response.writeHead(source.status, headers);
        await pipeline(Readable.fromWeb(source.body), response, { signal });
      });
    } catch (error) {
      if (response.headersSent || response.destroyed) return response.destroy();
      const status = [401, 403, 404, 409, 412, 416].includes(error.status) ? error.status : 502;
      response.writeHead(status).end();
    } finally { read.dispose(); }
  }
  function clear() {
    routes.clear();
    nonce = randomBytes(32);
  }
  return { previewUrl, servePreview, clear };
}
