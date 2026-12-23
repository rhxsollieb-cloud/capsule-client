import { createHash } from "node:crypto";
import { ContentCache } from "../cache/content-store.mjs";
import { withCachedStream } from "../cache/content-stream.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { stale } from "./preview-pages.mjs";

// Only an immutable, content-addressed path may survive a change to its
// container. Never apply this rule to a mutable filename or a bare digest.
export function useImmutable(session, name, options, operation) {
  name = capsuleName(name);
  const { commit, sha256, signal, local, fresh, expectedToken, range } = options;
  const entry = entryPath(options.entry);
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
      entry.split("/").at(-1).split(".")[0] !== sha256)
    throw new TypeError("不可变原件的文件名需要是清单中的 SHA-256，可带扩展名");
  if (fresh || expectedToken !== undefined || range !== undefined)
    throw new TypeError("不可变原件需要清单提交号，逐次核验或范围读取请使用流式原件接口");
  if (local !== undefined && typeof local !== "function") throw new TypeError("本机候选需要读取函数");
  return session.withGrant(name, { commit, signal }, (api, check) => {
    const cache = new ContentCache(api.outer?.config ?? api.config);
    const identity = cache.identity(name, entry, api.scope);
    async function load() {
      check();
      // Import an existing local copy only on a miss. It never authorizes a
      // path or binds the caller's bytes to a server commit for ordinary GET.
      const candidate = await local?.({ signal });
      check();
      if (candidate !== undefined) {
        if (!(candidate instanceof Uint8Array)) throw new TypeError("本机候选需要 Buffer 或 Uint8Array");
        if (createHash("sha256").update(candidate).digest("hex") === sha256) {
          const tag = createHash("sha256").update("blob " + candidate.length + "\0").update(candidate).digest("hex");
          return new Response(candidate, { headers: { ETag: '"' + tag + '"', "Content-Length": String(candidate.length) } });
        }
      }
      const timeout = AbortSignal.timeout(30 * 60 * 1000);
      try {
        const response = await api.response(api.path(name, "content", { entry }), {
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (response.headers.get("X-Capsule-Commit") !== commit) {
          await response.body?.cancel().catch(() => {});
          throw stale();
        }
        return response;
      } catch (error) {
        if ([404, 409, 412].includes(error.status)) {
          check();
          session.invalidate();
        }
        throw error;
      }
    }
    function read(consume) {
      check();
      return withCachedStream(cache, identity, { sha256, signal, load }, response => {
        check();
        return consume(response);
      });
    }
    return operation(read, api, check);
  });
}
