import { createHash } from "node:crypto";
import { ApiClient } from "../api/client.mjs";
import { scopedApi } from "../api/scope.mjs";
import { revalidatedContent, expectedContentToken } from "../cache/content.mjs";
import { configuredConnection } from "../operations/auth.mjs";
import { renewProjectLogin } from "../connection/project-login.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";

async function withSkillApi(env, scope, incarnation, operation) {
  const mode = env.CAPSULE_SKILL_MODE ?? "remote";
  if (!["local", "remote"].includes(mode) || (env.CAPSULE_LOCAL_WORKSPACE !== undefined && mode !== "local"))
    throw new Error("Skill 运行模式不匹配");
  const development = mode === "local" ? await (await import("./development.mjs")).openDevelopment(env) : undefined;
  try {
    const config = development?.config ?? await renewProjectLogin(configuredConnection(env), env);
    const outer = new ApiClient(config);
    const api = scope === undefined ? outer : await scopedApi(outer, scope, incarnation);
    return await operation(api);
  } finally {
    await development?.close();
  }
}

// A pinned scope is checked by both peers on the stat request itself.
export function statSkillCapsule(name, { scope, incarnation, signal } = {}) {
  name = capsuleName(name);
  if (scope !== undefined) {
    scope = capsuleName(scope);
    incarnation ??= process.env.CAPSULE_SCOPE_INCARNATION;
  } else if (incarnation !== undefined) throw new Error("内部库身份必须与宿主 scope 一起提供");
  return withSkillApi(process.env, scope, incarnation, api =>
    api.json(api.path(name), "GET", undefined, {}, { signal }));
}

// Share only concurrent reads under the same credentials and version guard.
// The normal client cache owns persistent bytes, validation and eviction.
export function createSkillReader(env = process.env) {
  const pending = new Map();
  return async function readSkillContent(name, entry, { scope, incarnation, expectedToken, signal } = {}) {
    signal?.throwIfAborted();
    name = capsuleName(name);
    if (entry !== undefined) entry = entryPath(entry);
    if (scope !== undefined) {
      scope = capsuleName(scope);
      incarnation ??= env.CAPSULE_SCOPE_INCARNATION;
    } else if (incarnation !== undefined) {
      throw new Error("内部库身份必须与宿主 scope 一起提供");
    }
    expectedToken = expectedContentToken(expectedToken);
    return withSkillApi(env, scope, incarnation, api =>
      readWithApi(api, name, entry, { expectedToken, signal }));
  };

  async function readWithApi(api, name, entry, { expectedToken, signal }) {
    const { config } = api;
    const read = async () => {
      const { response, cacheHit, cached } = await revalidatedContent(api, name, entry, { expectedToken, signal });
      return {
        name, entry, bytes: Buffer.from(await response.arrayBuffer()),
        etag: response.headers.get("ETag"), commit: response.headers.get("X-Capsule-Commit"),
        token: response.headers.get("X-Capsule-Token"), cacheHit, cached,
      };
    };
    // An independent abort signal must not interrupt another caller's read.
    if (signal) return read();
    const key = createHash("sha256").update(JSON.stringify([
      config.home, config.serverUrl, config.development?.url, config.token, api.scope, name, entry, expectedToken,
    ])).digest("hex");
    const running = pending.get(key);
    if (running) {
      const value = await running;
      return { ...value, bytes: Buffer.from(value.bytes) };
    }
    const task = read();
    pending.set(key, task);
    try {
      const value = await task;
      return { ...value, bytes: Buffer.from(value.bytes) };
    } finally {
      pending.delete(key);
    }
  }
}

export const readSkillContent = createSkillReader();
