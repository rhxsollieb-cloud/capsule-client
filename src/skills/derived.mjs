import { createHash } from "node:crypto";
import { boundedBytes } from "../cache/content.mjs";
import { ContentCache, contentLimits, derivedEntry, strongContentTag } from "../cache/content-store.mjs";
import { capsuleName } from "../system/paths.mjs";
import { createContentSession } from "./previews.mjs";
import { useImmutable } from "./immutable.mjs";

// Do not silently alias undefined, non-finite numbers or non-JSON objects to
// JSON null or {}. Only object keys are sorted, never the elements of arrays.
function canonicalParams(value, parents = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return value;
  if (typeof value !== "object" || parents.has(value)) throw new TypeError("派生参数必须是无循环引用的 JSON 值");
  parents.add(value);
  const keys = Object.keys(value);
  let result;
  if (Array.isArray(value)) {
    if (keys.length !== value.length || keys.some((key, i) => key !== String(i))) throw new TypeError("派生参数需要连续的 JSON 数组");
    result = value.map(item => canonicalParams(item, parents));
  } else {
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError("派生参数需要普通 JSON 对象");
    result = Object.fromEntries(keys.sort().map(key => [key, canonicalParams(value[key], parents)]));
  }
  parents.delete(value);
  return result;
}

function resultBytes(value) {
  if (typeof value !== "string" && !(value instanceof Uint8Array))
    throw new TypeError("派生结果需要 Buffer、Uint8Array 或字符串");
  if (Buffer.byteLength(value) > contentLimits.fileBytes)
    throw Object.assign(new Error("派生结果超过本机缓冲上限"), { status: 413, code: "CONTENT_TOO_LARGE" });
  return Buffer.from(value);
}

export async function getOrCreateDerived(options, session) {
  const { source, entry, sha256, operation, version, params = {}, create, createFromStream,
    scope, incarnation, expectedToken, signal, fresh, commit } = options;
  signal?.throwIfAborted();
  const skill = capsuleName(process.env.CAPSULE_SKILL_NAME);
  const name = capsuleName(source);
  if (typeof operation !== "string" || !operation.trim()) throw new TypeError("请指定派生操作名称");
  if (!Number.isSafeInteger(version) && (typeof version !== "string" || !version.trim())) throw new TypeError("请指定派生操作版本");
  if (createFromStream !== undefined ? typeof createFromStream !== "function" || create !== undefined || !sha256
    : typeof create !== "function") throw new TypeError("请提供一个本地派生函数，流式派生需要不可变原件摘要");
  const parameters = canonicalParams(params);
  const codeScope = process.env.CAPSULE_SKILL_CODE_SCOPE;
  const owner = codeScope ? [skill, codeScope, process.env.CAPSULE_SCOPE_INCARNATION] : [skill];
  session ??= createContentSession({ scope, incarnation });
  if (sha256 !== undefined) {
    // A verified catalog already identifies the original. A derived hit
    // should not load, lock or even require a cached copy of that original.
    return useImmutable(session, name, options, (read, api, check) =>
      derive(api, "sha256:" + sha256, read, check));
  }
  return session.useSource(name, { entry, expectedToken, signal, fresh, commit }, async (response, api) => {
    const etag = response.headers.get("ETag");
    if (!strongContentTag(etag)) {
      await response.body?.cancel();
      throw Object.assign(new Error("原件缺少可核验的 ETag"), { status: 502, code: "CONTENT_INTEGRITY" });
    }
    return derive(api, etag, consume => consume(response));
  });

  async function derive(api, etag, read, check = () => signal?.throwIfAborted()) {
    const cache = new ContentCache(api.outer?.config ?? api.config);
    const original = cache.identity(name, entry, api.scope);
    const key = createHash("sha256").update(JSON.stringify([
      "skill-derived-v1", owner, api.config.token, original.key, etag, operation, version, parameters,
    ])).digest("hex");
    const identity = { key, name, entry: derivedEntry, file: key + ".bin" };
    const hot = await cache.hotPreview(identity, { signal });
    if (hot) return hot.bytes;
    return cache.entry(identity, async () => {
      const hit = await cache.read(identity, contentLimits.fileBytes, { signal });
      signal?.throwIfAborted();
      if (hit) return hit.bytes;
      const value = await read(async response => {
        if (createFromStream) return createFromStream(response, { signal });
        const bytes = await boundedBytes(response, contentLimits.fileBytes, signal);
        check();
        return create(bytes, { signal });
      });
      check();
      const output = resultBytes(value);
      const tag = createHash("sha256").update(`blob ${output.length}\0`).update(output).digest("hex");
      await cache.publish(identity, output, '"' + tag + '"', { signal });
      return output;
    }, { signal });
  }
}
