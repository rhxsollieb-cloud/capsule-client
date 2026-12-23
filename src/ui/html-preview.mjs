import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isHtmlPage, pageEntries } from "../../web/capsule-kinds.mjs";
import { entryPath } from "../system/paths.mjs";
import { uiError } from "./errors.mjs";
import { mediaType, readOriginal } from "./media.mjs";
import { browserReadSignal } from "./read-signal.mjs";

const lifetime = 30 * 60 * 1000;
const sdkFile = new URL("./html-sdk.js", import.meta.url);
const resourceTypes = new Map([
  [".css", "text/css; charset=utf-8"], [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"], [".json", "application/json"],
  [".csv", "text/csv; charset=utf-8"], [".svg", "image/svg+xml"], [".ico", "image/x-icon"],
  [".woff", "font/woff"], [".woff2", "font/woff2"], [".ttf", "font/ttf"], [".otf", "font/otf"],
  [".vtt", "text/vtt"], [".flac", "audio/flac"], [".opus", "audio/ogg"],
]);

function policy(root, parent) {
  return [
    "sandbox allow-scripts", "default-src 'none'", "base-uri 'none'", "form-action 'none'",
    "frame-ancestors " + parent, "worker-src 'none'", "script-src 'unsafe-inline' " + root,
    "style-src 'unsafe-inline' " + root, "img-src data: blob: " + root,
    "media-src data: blob: " + root, "font-src data: " + root, "connect-src " + root,
  ].join("; ");
}

function resourcePath(raw) {
  try {
    const path = decodeURIComponent(raw);
    return entryPath(path.endsWith("/") || !path ? path + pageEntries.html : path);
  } catch { throw uiError("页面资源路径无效"); }
}

const head = { method: "HEAD", headers: {} };

function checkPage(cap, token) {
  if (cap.kind !== "html" || cap.permissions?.read === false) throw uiError("仅支持可读的 HTML 胶囊", 403);
  if (cap.token !== token) throw uiError("页面版本已变化，请核对源码后重新打开。", 409);
}

async function serve(request, response, view, entry) {
  const reading = browserReadSignal(request, response);
  const signal = AbortSignal.any([reading.signal, view.controller.signal]);
  try {
    // Only this exact path is reserved. The script is identical for every preview.
    const sdk = entry === "__capsule__/sdk.js";
    const local = sdk ? await readFile(sdkFile, { signal }) : entry === view.entry ? view.draft : undefined;
    // Even a local draft must still refer to an accessible original of the same version.
    const source = sdk ? undefined : await readOriginal(view.api, local ? head : request, {
      name: view.name, entry, expectedToken: view.token, signal,
    });
    signal.throwIfAborted();
    const type = isHtmlPage("html", entry) ? "text/html; charset=utf-8"
      : resourceTypes.get(extname(entry).toLowerCase()) || mediaType(entry) || "application/octet-stream";
    const headers = {
      "Content-Type": type,
      "Content-Security-Policy": view.policy,
      // Opaque sandbox origins need credential-free CORS for modules, fonts and fetch().
      // Each cap resource is rechecked against the authority. The SDK is a local static file.
      "Access-Control-Allow-Origin": "*",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), payment=()",
      "X-DNS-Prefetch-Control": "off",
    };
    if (local) headers["Content-Length"] = local.length;
    else for (const key of ["content-length", "content-range", "accept-ranges", "etag"]) {
      const value = source.headers.get(key);
      if (value !== null && source.status !== 304) headers[key] = value;
    }
    const status = source?.status ?? 200;
    response.writeHead(status, headers);
    if (request.method === "HEAD" || status === 304) response.end();
    else if (local) response.end(local);
    else await pipeline(Readable.fromWeb(source.body), response, { signal });
  } finally { reading.dispose(); }
}

// This listener has no workbench routes, no cookies and no filesystem root.
// Only the session-protected workbench can open, extend or revoke a preview.
export class HtmlPreviews {
  #views = new Map();
  #server;
  #listening;
  #closed = false;

  async #origin() {
    if (this.#closed) throw uiError("预览服务已关闭", 503);
    if (!this.#server) {
      const server = this.#server = createServer((request, response) => this.#handle(request, response));
      server.listen(0, "127.0.0.1");
      this.#listening = once(server, "listening").catch(error => {
        this.#server = undefined;
        throw error;
      });
    }
    await this.#listening;
    if (this.#closed) throw uiError("预览服务已关闭", 503);
    return "http://127.0.0.1:" + this.#server.address().port;
  }

  async open(api, parent, { name, entry, token, body }, signal) {
    if (!isHtmlPage("html", entry) || body !== undefined && (typeof body !== "string" || body.includes("\0")))
      throw uiError("预览需要 HTML 页面和有效的文本草稿");
    const cap = await api.json(api.path(name), "GET", undefined, {}, { signal });
    checkPage(cap, token);
    const original = await readOriginal(api, head, { name, entry, expectedToken: token, signal });
    if (body === "" || body === undefined && original.headers.get("content-length") === "0") return { empty: true };
    const origin = await this.#origin();
    signal?.throwIfAborted();
    if (this.#views.size >= 32) throw uiError("打开的 HTML 预览过多，请先关闭其他预览。", 429);
    const id = randomBytes(32).toString("hex");
    const root = origin + "/" + id + "/";
    const timer = setTimeout(() => this.release(id), lifetime);
    timer.unref();
    this.#views.set(id, {
      api, name, token, entry, policy: policy(root, parent), timer, controller: new AbortController(),
      draft: body === undefined ? undefined : Buffer.from(body),
    });
    return { id, url: root + entry.split("/").map(encodeURIComponent).join("/") };
  }

  #active(id) {
    const view = this.#views.get(id);
    if (!view) throw uiError("HTML 预览已结束，请重新打开。", 410);
    return view;
  }

  async check(id) {
    const view = this.#active(id);
    const cap = await view.api.json(view.api.path(view.name));
    // The workbench can release the view or switch identity during the lookup.
    this.#active(id);
    checkPage(cap, view.token);
    return { active: true };
  }

  renew(id) {
    this.#active(id).timer.refresh();
    return { active: true };
  }

  release(id) {
    const view = this.#views.get(id);
    if (view) {
      this.#views.delete(id);
      clearTimeout(view.timer);
      view.controller.abort();
    }
    return { active: false };
  }

  clear() {
    for (const id of this.#views.keys()) this.release(id);
  }

  async close() {
    this.#closed = true;
    this.clear();
    if (!this.#server) return;
    await this.#listening;
    const server = this.#server;
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }

  async #handle(request, response) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    try {
      if (!["GET", "HEAD"].includes(request.method)) throw uiError("预览只读", 405);
      if (request.headers.host !== "127.0.0.1:" + request.socket.localPort ||
          request.headers["sec-fetch-dest"] === "document" ||
          request.headers.origin && request.headers.origin !== "null")
        throw uiError("此资源仅用于隔离预览", 403);
      const match = /^\/([a-f0-9]{64})\/(.*)$/u.exec(request.url.split("?")[0]);
      const view = match && this.#views.get(match[1]);
      if (!view) throw uiError("预览已结束", 404);
      await serve(request, response, view, resourcePath(match[2]));
    } catch (error) {
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      // Never echo upstream error details (including other cap metadata) into a scriptable frame.
      const status = error.status || 502;
      response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": "default-src 'none'; sandbox" });
      response.end(status === 409 ? "页面版本已变化，请在工作台刷新。" : "无法加载页面资源（" + status + "）");
    }
  }
}
