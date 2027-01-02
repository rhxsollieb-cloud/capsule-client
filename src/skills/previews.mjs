import { createHash } from "node:crypto";
import { ContentCache, contentLimits } from "../cache/content-store.mjs";
import { shareHotContent } from "../cache/content-hot.mjs";
import { revalidatedContent } from "../cache/content.mjs";
import { previewContent } from "../cache/preview.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { directoryPage, searchPage } from "./directory.mjs";
import { readSkillContent, withSkillApi } from "./remote.mjs";
import { readAsset } from "./assets.mjs";
import { previewPages, previewLifetime, stale } from "./preview-pages.mjs";

function account(api) {
  const { serverUrl, home, token, sessionExpiresAt } = api.config;
  if (api.config.identitySource === "session" && sessionExpiresAt && !(Date.parse(sessionExpiresAt) > Date.now())) throw stale();
  return createHash("sha256").update(JSON.stringify([serverUrl, home, token, api.scope?.incarnation])).digest("hex");
}

export function createContentSession({ scope, incarnation } = {}, changed = () => {}, guard) {
  const pages = previewPages();
  let owner, bundle, generation = 0, memory = {};

  function invalidate() {
    generation++;
    bundle = undefined;
    pages.invalidate(false);
  }

  function connect(signal, operation, listing = false) {
    return withSkillApi(process.env, { scope, incarnation, signal }, async api => {
      guard?.(api);
      incarnation ??= api.scope?.incarnation;
      if (incarnation !== api.scope?.incarnation) throw stale();
      const current = account(api);
      owner ??= current;
      if (owner !== current) {
        invalidate();
        pages.invalidate(true);
        memory = {};
        owner = current;
        changed();
        if (!listing) throw stale();
      }
      shareHotContent(api.outer?.config ?? api.config, memory);
      try {
        return await operation(api);
      } catch (error) {
        if (error.status === 401 || error.status === 403) invalidate();
        throw error;
      }
    });
  }

  // Collaborative editors already read the head before they inspect a
  // manifest. Keep that exact grant in this session, never a caller's token.
  async function stat(name, { signal } = {}) {
    name = capsuleName(name);
    return connect(signal, async api => {
      const version = generation;
      try {
        const state = await api.json(api.path(name), "GET", undefined, {}, { signal });
        signal?.throwIfAborted();
        if (version !== generation || state.name !== name || !state.commit || !state.permissions?.read) throw stale();
        pages.remember(name, state.commit, true);
        return state;
      } catch (error) {
        if (version === generation) invalidate();
        throw error;
      }
    }, true);
  }

  function withGrant(name, { commit, signal }, operation) {
    if (typeof commit !== "string" || !commit) throw stale();
    return connect(signal, async api => {
      const version = generation;
      await pages.resolve(api, name, { commit, signal });
      function check() {
        signal?.throwIfAborted();
        if (version !== generation || pages.current(name) !== commit) throw stale();
      }
      check();
      const result = await operation(api, check);
      check();
      return result;
    });
  }

  // Asset pointers in the same Skill package all share one code version.
  async function readThumbnail(api, thumbnail, signal) {
    return readAsset(thumbnail.root, thumbnail.entry, { signal }, async (name, entry, options) => {
      const code = options.scope ? api : api.outer ?? api;
      if (options.scope && (options.scope !== code.scope?.name ||
          process.env.CAPSULE_SCOPE_INCARNATION !== code.scope?.incarnation))
        return readSkillContent(name, entry, options);
      if (!bundle || bundle.scope !== code.scope?.incarnation || bundle.name !== name ||
          performance.now() >= bundle.until || Date.now() >= bundle.expiresAt) {
        const current = code.json(code.path(name));
        bundle = { name, scope: code.scope?.incarnation, until: performance.now() + previewLifetime,
          expiresAt: Date.now() + previewLifetime, current };
        current.catch(() => { if (bundle?.current === current) bundle = undefined; });
      }
      const current = await bundle.current;
      if (current.name !== name || current.commit !== options.commit || current.permissions?.read === false) throw stale();
      const cache = new ContentCache(code.outer?.config ?? code.config);
      const identity = cache.identity(name, entry, code.scope);
      const hit = await cache.hotPreview(identity, { etag: options.etag, signal }) ??
        await cache.read(identity, contentLimits.fileBytes, { signal });
      if (hit?.etag === options.etag) return { bytes: hit.bytes, commit: current.commit };
      const { response } = await revalidatedContent(code, name, entry, { expectedToken: current.token, signal });
      return { bytes: Buffer.from(await response.arrayBuffer()), commit: response.headers.get("X-Capsule-Commit") };
    });
  }

  // Explicit version tokens and fresh reads always go to the authority.
  // Other reads can use a previous grant, but never one supplied by the caller.
  function useSource(name, { entry, commit, range, signal, thumbnail, expectedToken, fresh }, consume) {
    name = capsuleName(name);
    if (entry !== undefined) entry = entryPath(entry);
    return connect(signal, async api => {
      const version = generation;
      let response;
      try {
        const strict = fresh || expectedToken !== undefined;
        if (!strict && (commit !== undefined || pages.current(name))) {
          commit = await pages.resolve(api, name, { commit, signal });
          signal?.throwIfAborted();
          if (thumbnail) {
            const bytes = await readThumbnail(api, thumbnail, signal);
            response = new Response(bytes, { headers: { "Content-Length": String(bytes.length) } });
          } else response = await previewContent(api, name, entry, { commit, range, signal });
        } else {
          if (thumbnail || range !== undefined) throw stale();
          ({ response } = await revalidatedContent(api, name, entry, { expectedToken, signal }));
          if (version !== generation) throw stale();
          const actual = response.headers.get("X-Capsule-Commit");
          if (commit !== undefined && commit !== actual) throw stale();
          if (strict && pages.current(name) && pages.current(name) !== actual) invalidate();
          if (!strict) pages.remember(name, actual);
        }
        signal?.throwIfAborted();
        if (!strict && (version !== generation || (commit && pages.current(name) !== commit))) throw stale();
        const reading = generation;
        const result = await consume(response, api);
        if (reading !== generation) throw stale();
        return result;
      } catch (error) {
        if ([404, 409, 412].includes(error.status) && error.code !== "PREVIEW_CHANGED") invalidate();
        throw error;
      } finally {
        if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
      }
    });
  }
  function withPreview(name, entry, { commit, range, signal, thumbnail }, consume) {
    if (!commit || typeof consume !== "function") throw new Error("预览需要清单提交号和流处理函数");
    return useSource(name, { entry, commit, range, signal, thumbnail }, source => consume(source));
  }
  const list = (read, options, reuse) => connect(options?.signal, api => pages.list(api, read, options, reuse), true);
  return {
    list: (options, reuse) => list(directoryPage, options, reuse),
    search: (options, reuse) => list(searchPage, options, reuse),
    resolve: (name, { commit, signal }) => connect(signal, api => pages.resolve(api, name, { commit, signal, allowSingle: true })),
    connect, invalidate, withPreview, useSource, stat, withGrant,
  };
}

// Compatibility for Skills using the original explicit listing API.
export function createSkillPreviewSession(options) {
  const session = createContentSession(options);
  return Object.freeze({
    readSkillDirectory: options => session.list(options, false),
    searchSkillCapsules: options => session.search(options, false),
    invalidate: session.invalidate, withPreview: session.withPreview,
  });
}
