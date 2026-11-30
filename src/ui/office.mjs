import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { officeScriptOrigin } from "../config.mjs";
import { sessionPath } from "../office/sessions.mjs";
import { uiError } from "./errors.mjs";
import { browserReadSignal } from "./read-signal.mjs";

export function officeContentPolicy(config) {
  const origin = officeScriptOrigin(config);
  const external = origin ? " " + origin : "";
  return `default-src 'none'; script-src 'self'${external}; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'${external}; frame-src${external} http://127.0.0.1:* http://localhost:*; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

export async function sendOfficeRecovery(response, url, api, request) {
  const read = browserReadSignal(request, response);
  try { return await pipeRecovery(response, url, api, read.signal); }
  finally { read.dispose(); }
}

async function pipeRecovery(response, url, api, signal) {
  const source = await api.response(sessionPath(url.searchParams.get("id"), "recovery"), { signal });
  if (!source.body) throw uiError("恢复原件内容为空", 502);
  const disposition = source.headers.get("Content-Disposition");
  const headers = {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": disposition?.startsWith("attachment;") ? disposition : 'attachment; filename="office-recovery"',
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  const length = source.headers.get("Content-Length");
  if (length) headers["Content-Length"] = length;
  response.writeHead(200, headers);
  await pipeline(Readable.fromWeb(source.body), response, { signal });
}
