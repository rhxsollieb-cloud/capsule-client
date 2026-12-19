import { capsuleName } from "../system/paths.mjs";

const header = "X-Capsule-Scope-Incarnation";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;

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
  checkIncarnation(result?.incarnation);
  if (result.name !== name || expected !== undefined && expected !== result.incarnation)
    throw Object.assign(new Error("宿主或内部库身份已变化，请重新核对"), { code: "SCOPE_CHANGED", status: 409 });
  return result;
}

export async function scopedApi(api, name, expected) {
  const incarnation = expected === undefined ? (await readScope(api, name)).incarnation : expected;
  checkIncarnation(incarnation);
  const scoped = Object.create(api);
  scoped.scope = { prefix: prefix(name), incarnation };
  return scoped;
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
