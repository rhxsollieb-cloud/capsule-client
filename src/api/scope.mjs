import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { capsuleName } from "../system/paths.mjs";
import { ApiClient } from "./client.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const invalid = (message) => Object.assign(new Error(message), { code: "INVALID_SCOPE", status: 400 });

async function scopeHome(config, scope) {
  const key = createHash("sha256").update(config.serverUrl + "\0" + scope.incarnation).digest("hex");
  const parent = join(config.home, "scopes"), home = join(parent, key);
  for (const path of [parent, home]) {
    const info = await lstat(path).catch((error) => { if (error.code !== "ENOENT") throw error; });
    if (info && !info.isDirectory()) throw invalid("作用域缓存必须是普通目录");
  }
  return home;
}

const header = "X-Capsule-Scope-Incarnation";

function prefix(name) {
  if (!name) throw new Error("请在命令前指定 --scope 宿主 Skill 名称");
  return "/api/scopes/" + encodeURIComponent(capsuleName(name));
}

function checkIncarnation(value) {
  if (typeof value !== "string" || !uuid.test(value))
    throw Object.assign(new Error("内部库身份无效，请重新查询 extensions"), { code: "INVALID_SCOPE_INCARNATION" });
}

export async function readScope(api, name, expected) {
  if (expected !== undefined) checkIncarnation(expected);
  const result = await api.json(prefix(name));
  if (result?.name !== name || typeof result.incarnation !== "string" || !uuid.test(result.incarnation))
    throw invalid("服务端返回的宿主或内部库身份无效");
  if (expected !== undefined && expected !== result.incarnation)
    throw Object.assign(new Error("宿主或内部库身份已变化，请重新核对"), { code: "SCOPE_CHANGED", status: 409 });
  return result;
}

async function bindScope(outer, info) {
  if (outer.scope) throw invalid("不能在已有内部库中递归打开另一个作用域");
  const scope = Object.freeze({ ...info, prefix: prefix(info.name) });
  const home = await scopeHome(outer.config, scope);
  const api = new ApiClient({ ...outer.config, scope, home }, outer.fetcher);
  Object.defineProperty(api, "outer", { value: outer });
  return api;
}

// A pinned content read can go directly to the host. The server verifies its
// identity on the request and the client checks it again on 200/304 responses.
export async function scopedApi(api, name, expected) {
  const incarnation = expected === undefined ? (await readScope(api, name)).incarnation : expected;
  checkIncarnation(incarnation);
  return bindScope(api, { name, incarnation });
}

export async function createScopedClient(config, skill, fetcher = fetch, expected) {
  if (config.scope) throw invalid("不能在已有内部库中递归打开另一个作用域");
  const outer = new ApiClient(config, fetcher);
  const info = await readScope(outer, capsuleName(skill), expected);
  if (!Array.isArray(info.kinds) || !info.kinds.length || info.kinds.some(kind => typeof kind !== "string" || !kind))
    throw invalid("服务端返回的 Skill 类型登记无效");
  return bindScope(outer, { ...info, kinds: Object.freeze(info.kinds.slice()) });
}

export function routeScope(scope, url, headers) {
  // Authorize the canonical API route before adding the namespace. For
  // example, a protected PUT must still carry its existing lease proof.
  if (!/^\/api\/(?:capsules|mounts|search|overview|events|health)(?:\/|$)/u.test(url.pathname))
    throw Object.assign(new Error("该接口不支持内部库"), { code: "INVALID_SCOPE_PATH" });
  url.pathname = scope.prefix + url.pathname.slice("/api".length);
  headers.set(header, scope.incarnation);
}

export async function checkScopeResponse(scope, response, mutating) {
  if (response.headers.get(header) === scope.incarnation) return;
  await response.body?.cancel().catch(() => {});
  const hint = mutating ? "，写入结果未确认，请先核对版本和事件，勿重放" : "";
  throw Object.assign(new Error("服务端未确认原内部库身份" + hint), {
    code: "SCOPE_RESPONSE_INVALID", status: 502, ...(mutating ? { uncertain: true } : {}),
  });
}
