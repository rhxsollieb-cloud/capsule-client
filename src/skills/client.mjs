import { skillOperations } from "./operations.mjs";
import { skillWork } from "./work.mjs";
import { boundedBytes } from "../cache/content.mjs";
import { contentLimits } from "../cache/content-store.mjs";
import { getOrCreateDerived } from "./derived.mjs";
import { useImmutable } from "./immutable.mjs";
import { createContentSession } from "./previews.mjs";
import { previewRoutes } from "./preview-routes.mjs";

// Reuse one client per Skill and scope. The browser receives only relative
// preview URLs, never a local filename, an API object or an authorization token.
export function createSkillClient({ scope, incarnation } = {}) {
  return boundClient({ scope, incarnation });
}

export function boundClient({ scope, incarnation }, guard) {
  const session = createContentSession({ scope, incarnation }, () => routes.clear(), guard);
  const routes = previewRoutes(session);
  function checkScope(options) {
    if (options?.scope !== undefined || options?.incarnation !== undefined)
      throw new Error("请在 createSkillClient 中固定 scope 与 incarnation，不能按次切换库");
    return options;
  }

  function list(path = "/", options = {}) {
    const { fresh, ...query } = checkScope(typeof path === "string" ? { ...options, path } : path);
    return session.list(query, !fresh);
  }
  function search(options = {}) {
    const { fresh, ...query } = checkScope(options);
    return session.search(query, !fresh);
  }
  function open(name, options = {}) {
    const { entry, commit, expectedToken, fresh, signal } = checkScope(options);
    if (options.sha256 !== undefined)
      return withImmutable(name, options, response => boundedBytes(response, contentLimits.fileBytes, signal));
    return session.useSource(name, { entry, commit, expectedToken, fresh, signal }, response =>
      boundedBytes(response, contentLimits.fileBytes, signal));
  }
  async function withImmutable(name, options, consume) {
    if (typeof consume !== "function") throw new TypeError("不可变原件需要流处理函数");
    return useImmutable(session, name, checkScope(options), read => read(consume));
  }
  async function readText(name, options) {
    const bytes = await open(name, options);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  return Object.freeze({
    ...skillOperations(session, checkScope),
    work: skillWork({ scope, incarnation }, session.invalidate, guard),
    list, search, open, readText, withImmutable, invalidate: session.invalidate,
    stat: (name, options) => session.stat(name, checkScope(options)),
    previewUrl: (name, options) => routes.previewUrl(name, checkScope(options)), servePreview: routes.servePreview,
    withPreview: (name, entry, options, consume) => session.withPreview(name, entry, checkScope(options), consume),
    cache: Object.freeze({ getOrCreate: options => getOrCreateDerived(checkScope(options), session) }),
  });
}
