import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { uiError } from "./errors.mjs";
import { leasedApi } from "../operations/leases.mjs";
import { capsuleArchive, markdownFilename } from "../operations/capsule-archive.mjs";
import { assertContentVersion, expectedContentToken, revalidatedContent } from "../cache/content.mjs";
import { browserReadSignal } from "./read-signal.mjs";

const previewTypes = new Map([
  [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".png", "image/png"],
  [".gif", "image/gif"], [".webp", "image/webp"], [".avif", "image/avif"],
  [".mp4", "video/mp4"], [".webm", "video/webm"], [".mov", "video/quicktime"],
  [".mp3", "audio/mpeg"], [".wav", "audio/wav"], [".ogg", "audio/ogg"],
  [".m4a", "audio/mp4"], [".txt", "text/plain; charset=utf-8"],
]);

export function mediaType(filename) {
  return previewTypes.get(extname(filename).toLowerCase());
}

function target(url) {
  try {
    const name = capsuleName(url.searchParams.get("name"));
    const raw = url.searchParams.get("entry");
    return { name, entry: raw === null ? undefined : entryPath(raw) };
  } catch (error) {
    throw uiError(error.message);
  }
}

function disposition(filename, download) {
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, (char) =>
    "%" + char.charCodeAt(0).toString(16).toUpperCase());
  return `${download ? "attachment" : "inline"}; filename="download"; filename*=UTF-8''${encoded}`;
}

export async function sendArchive(request, response, url, api) {
  const read = browserReadSignal(request, response);
  try {
    const { name } = target(url);
    const { filename, stream } = await capsuleArchive(api, {
      name, path: url.searchParams.get("path"), positionToken: url.searchParams.get("position"),
      filter: url.searchParams.get("filter") || "",
    }, read.signal);
    response.writeHead(200, {
      "Content-Type": "application/zip", "Content-Disposition": disposition(filename, true),
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    await pipeline(Readable.fromWeb(stream), response, { signal: read.signal });
  } finally { read.dispose(); }
}

export async function sendMedia(request, response, url, api) {
  const read = browserReadSignal(request, response);
  try { return await pipeMedia(request, response, url, api, read.signal); }
  finally { read.dispose(); }
}

async function pipeMedia(request, response, url, api, signal) {
  const { name, entry } = target(url);
  let expectedToken = expectedContentToken(url.searchParams.get("version") ?? undefined);
  let filename = basename(entry || name);
  if (url.searchParams.get("download") === "1" && entry === "README.md") {
    const cap = await api.json(api.path(name), "GET", undefined, {}, { signal });
    if (cap.kind === "markdown") filename = markdownFilename(name);
    expectedToken ??= cap.token;
  }
  const source = await readOriginal(api, request, { name, entry, expectedToken, signal });
  const type = mediaType(filename);
  const download = url.searchParams.get("download") === "1" || !type;
  const headers = {
    "Content-Type": type || "application/octet-stream",
    "Content-Disposition": disposition(filename, download),
    "Cache-Control": source.headers.has("ETag") ? "private, no-cache" : "no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  for (const header of ["content-length", "content-range", "accept-ranges", "etag", "x-capsule-commit", "x-capsule-token"]) {
    const value = source.headers.get(header);
    if (value !== null) headers[header] = value;
  }
  if (source.status === 304) { delete headers["content-length"]; delete headers["content-range"]; }
  response.writeHead(source.status, headers);
  if (source.status === 304 || request.method === "HEAD") { await source.body?.cancel(); response.end(); }
  else await pipeline(Readable.fromWeb(source.body), response, { signal });
}

// Range and browser validators go directly to the authority, without a full-file prefetch.
export async function readOriginal(api, request, { name, entry, expectedToken, signal }) {
  const conditionals = Object.fromEntries(["range", "if-range", "if-match", "if-none-match"]
    .filter((header) => request.headers[header] !== undefined).map((header) => [header, request.headers[header]]));
  const source = request.method === "HEAD" || Object.keys(conditionals).length
    ? await api.response(api.path(name, "content", { entry }), {
      method: request.method, headers: conditionals, signal,
    }, { allowNotModified: Boolean(request.headers["if-none-match"]) })
    : (await revalidatedContent(api, name, entry, { allowStreaming: true, signal, expectedToken })).response;
  await assertContentVersion(source, expectedToken);
  if (!source.body && source.status !== 304 && request.method !== "HEAD") throw uiError("原件内容为空", 502);
  return source;
}

export async function uploadMedia(request, url, api, maximum) {
  api = leasedApi(api, request.headers["x-capsule-lease"]);
  const { name, entry } = target(url);
  const token = request.headers["if-match"];
  if (typeof token !== "string" || !token) throw uiError("上传需要当前版本");
  const length = request.headers["content-length"];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > maximum))
    throw uiError("上传文件超过上限", 413);
  const uploads = join(api.config.home, "uploads");
  await mkdir(uploads, { recursive: true });
  const temporary = await mkdtemp(join(uploads, "ui-"));
  const file = join(temporary, "content");
  let size = 0;
  let handle;
  try {
    handle = await open(file, "wx");
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maximum) throw uiError("上传文件超过上限", 413);
      await handle.writeFile(chunk);
    }
    await handle.close();
    handle = undefined;
    return await api.upload(name, entry, file, token);
  } finally {
    if (handle) await handle.close();
    await rm(temporary, { recursive: true, force: true });
  }
}
