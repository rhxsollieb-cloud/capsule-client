import { action, contentUrl, sessionGuard } from "./api.mjs";
import { withEditLease } from "./edit-lease.mjs";
import { confirmHtmlAccess, reportHtmlWrite } from "./html-consent.mjs";
import { canEdit } from "./permissions.mjs";

const fields = {
  read: ["entry", "from", "around", "anchor", "limit"],
  entries: ["directory", "limit", "offset"],
  query: ["sql", "parameters", "limit", "offset"],
  media: ["entry"],
  write: ["token", "statements"],
};
const outputs = {
  read: ["name", "kind", "entry", "body", "lines", "commit", "token"],
  entries: ["items", "total", "nextOffset", "commit"],
  query: ["name", "kind", "columns", "items", "nextOffset", "commit", "token"],
  write: ["name", "kind", "results", "commit", "token", "eventId"],
};
const select = (record, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype;
const only = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
const fail = (message, code = "BAD_REQUEST", status = 400) => Object.assign(new Error(message), { code, status, public: true });
const conflict = () => fail("目标版本已变化，请重新读取并核对修改。", "VERSION_CONFLICT", 409);
const denied = () => fail("未授权本次操作。", "HTML_ACCESS_DENIED", 403);

function validate({ name, operation, options }) {
  if (typeof name !== "string" || !name || name.length > 180 || name !== name.trim().normalize("NFC") ||
      /[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      typeof operation !== "string" || !Object.hasOwn(fields, operation) || !only(options, fields[operation]))
    throw fail("请核对胶囊名称、方法和参数。");
  for (const [key, value] of Object.entries(options)) {
    if (["limit", "offset", "around", "from"].includes(key) ? !Number.isSafeInteger(value) :
      !["parameters", "statements"].includes(key) && typeof value !== "string") throw fail("参数类型无效。");
  }
  if (operation === "query" && !options.sql?.trim()) throw fail("请提供只读查询 SQL。");
  if (operation === "write") {
    const { statements, token } = options;
    if (!token || !Array.isArray(statements) || !statements.length || statements.length > 100 ||
        Array.from(statements).some(item => !only(item, ["sql", "parameters"]) || typeof item.sql !== "string" ||
          !/^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/iu.test(item.sql) || item.sql.includes("\0")))
      throw fail("请提交查询所得的版本和 1 至 100 条 INSERT、UPDATE、DELETE 或 REPLACE 语句。");
  }
  // Use the exact same plain JSON for the consent dialog and transmission.
  let json;
  try {
    json = JSON.stringify(options, (_key, value) => {
      if ((typeof value === "object" && value !== null && !plain(value) && !Array.isArray(value)) ||
          typeof value === "undefined" || typeof value === "number" && !Number.isFinite(value)) throw fail();
      return value;
    });
  } catch { throw fail("请使用有效的 JSON 参数。"); }
  if (new TextEncoder().encode(json).length > 1024 * 1024) throw fail("请求超过 1 MiB。", "PAYLOAD_TOO_LARGE", 413);
  return JSON.parse(json);
}

function publicError(error, submitted = false) {
  if (error.receipt) return error.receipt;
  const uncertain = submitted && (error.uncertain || !error.status || error.status >= 500);
  const status = error.status || 502;
  const message = uncertain ? "写入结果待核对，请检查原事件或数据库，勿重复提交。"
    : error.public ? error.message
    : error.code === "EDIT_BUSY" ? "目标正在编辑中。"
    : status === 409 ? "版本或编辑占用发生冲突，请重新读取。"
    : status === 410 ? "预览已过期，请重新打开。"
    : [401, 403, 404].includes(status) ? "目标不存在或没有访问权限。"
    : status === 400 ? "请求被拒绝，请检查参数或 SQL。"
    : "操作失败，请在工作台核对。";
  return { message, status, code: uncertain ? "RESULT_UNKNOWN" : error.code || "HTML_ACCESS_FAILED",
    ...(uncertain ? { uncertain: true } : {}), ...(submitted && error.eventId ? { eventId: error.eventId } : {}) };
}

async function media(cap, entry, signal) {
  const url = contentUrl(cap.name, entry, false, { token: cap.token });
  const init = { signal, cache: "no-store", redirect: "error" };
  const inspect = response => {
    if (!response.ok) throw Object.assign(new Error(), { status: response.status });
    if (!/^(image|audio|video)\//u.test(response.headers.get("content-type")))
      throw fail("仅支持工作台可预览的图片、音频和视频。", "UNSUPPORTED_MEDIA_TYPE", 415);
    const size = response.headers.get("content-length");
    if (!/^\d+$/u.test(size) || Number(size) > 32 * 1024 * 1024)
      throw fail("媒体需有明确长度，且不超过 32 MiB。", "PAYLOAD_TOO_LARGE", 413);
    return Number(size);
  };
  // Check size and media type before asking the local cache to load the original.
  const size = inspect(await fetch(url, { ...init, method: "HEAD" }));
  const response = await fetch(url, init);
  try {
    if (inspect(response) !== size) throw conflict();
    const blob = await response.blob();
    if (blob.size !== size) throw fail("媒体接收不完整。", "INVALID_RESPONSE", 502);
    return blob;
  } finally { if (!response.bodyUsed) await response.body?.cancel(); }
}

export function attachHtmlAccess(frame, preview, {
  host = globalThis.window, request = action, confirm = confirmHtmlAccess, report = reportHtmlWrite,
  lease = withEditLease, sameSession = sessionGuard(),
} = {}) {
  const lifecycle = new AbortController();
  const grants = new Map();
  const refused = new Set();
  let queued = 0, queue = Promise.resolve();

  async function run({ name, operation, options }, signal) {
    const active = () => {
      if (!sameSession() || signal.aborted || !frame.isConnected) throw denied();
    };
    const check = async () => {
      active();
      await request("html-check", { id: preview.id }, { signal });
      active();
    };
    const consent = async statements => {
      active();
      const accepted = await confirm({ ...preview, operation, target: name, statements, signal });
      active();
      if (!accepted) {
        if (!statements) refused.add(name);
        throw denied();
      }
      await check();
    };
    const stat = async () => {
      active();
      const cap = await request("stat", { name }, { signal });
      active();
      if (cap.name !== name || !cap.token || cap.permissions?.read !== true) throw denied();
      return cap;
    };
    if (refused.has(name)) throw denied();
    const grant = grants.get(name);
    if (operation === "write" && options.token !== grant?.queryToken) throw conflict();
    await check();
    if (!grant) await consent();
    const cap = await stat();
    if (operation === "write") {
      if (cap.kind !== "database" || !canEdit(cap)) throw denied();
      if (cap.token !== options.token) throw conflict();
      await consent(options.statements);
      let submitted = false;
      const notice = { source: preview.source, target: name };
      try {
        const result = await lease(name, "database", async proof => {
          await check();
          // Once submitted, keep the original receipt even if the user leaves the preview.
          submitted = true;
          return request("write", { name, ...options }, { lease: proof });
        });
        if (!result.token || !Array.isArray(result.results))
          throw Object.assign(new Error(), { eventId: result.eventId, uncertain: true });
        grants.set(name, { token: result.token, queryToken: result.token });
        if (sameSession()) report({ ...notice, ok: true, eventId: result.eventId });
        return select(result, outputs.write);
      } catch (error) {
        const detail = publicError(error, submitted);
        if (detail.uncertain) grants.delete(name);
        if (sameSession()) report({ ...notice, ok: false, ...detail });
        throw Object.assign(new Error(detail.message), { receipt: detail });
      }
    }
    if (grant && grant.token !== cap.token) await consent();
    if (operation === "query" && cap.kind !== "database") throw fail("query 仅支持数据库胶囊。");
    const result = operation === "media" ? await media(cap, options.entry, signal)
      : await request(operation, { name, ...options }, { signal });
    await check();
    if (operation !== "media") {
      const version = operation === "entries" ? (await stat()).token : result.token;
      if (version !== cap.token) throw conflict();
    }
    const queried = operation === "query" || grant?.queryToken === cap.token;
    grants.set(name, { token: cap.token, queryToken: queried ? cap.token : undefined });
    return operation === "media" ? result : select(result, outputs[operation]);
  }

  function receive({ source, origin, data, ports }) {
    if (!source || source !== frame.contentWindow || origin !== "null" || ports?.length !== 1 ||
        data?.type !== "capsule:html:request" || data.version !== 1 || data.id !== preview.id) return;
    const [port] = ports;
    const reply = payload => { try { port.postMessage(payload); } finally { port.close(); } };
    try {
      if (queued >= 16) throw fail("请等待前面的请求完成。", "BUSY", 429);
      const options = validate(data);
      const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(90000)]);
      // A single queue avoids overlapping dialogs and applying two writes to the same baseline.
      queued++;
      queue = queue.then(() => run({ name: data.name, operation: data.operation, options }, signal))
        .then(value => { if (!lifecycle.signal.aborted && sameSession()) reply({ ok: true, value }); else port.close(); },
          error => reply({ ok: false, error: publicError(error) }))
        .finally(() => { queued--; });
    } catch (error) { reply({ ok: false, error: publicError(error) }); }
  }

  host?.addEventListener("message", receive);
  return () => {
    host?.removeEventListener("message", receive);
    lifecycle.abort();
    grants.clear();
    refused.clear();
  };
}
