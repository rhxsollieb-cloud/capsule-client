import { LRUCache } from "lru-cache";
import { directoryPage, searchPage } from "./directory.mjs";

export const previewLifetime = 60_000;
export const stale = () => Object.assign(new Error("预览清单已变化，请刷新目录"), { code: "PREVIEW_CHANGED", status: 409 });
// Some systems pause the monotonic clock during sleep.
const valid = group => performance.now() < group.until && Date.now() < group.expiresAt;

async function single(api, { name, signal }) {
  const state = await api.json(api.path(name), "GET", undefined, {}, { signal });
  if (state.name !== name || !state.commit || state.permissions?.read === false) throw stale();
  return { items: [{ name, commit: state.commit }] };
}

// A caller can stop waiting without interrupting another card on the same page.
async function waitFor(pending, signal) {
  if (!signal) return pending;
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
  try { return await Promise.race([pending, aborted]); }
  finally { signal.removeEventListener("abort", cancel); }
}

export function previewPages() {
  const byName = new Map();
  const snapshots = new LRUCache({ maxSize: 8 * 1024 * 1024, maxEntrySize: 128 * 1024, sizeCalculation: data => Buffer.byteLength(data) });
  function forget(group) {
    snapshots.delete(group.id);
    for (const name of group.versions.keys()) if (byName.get(name) === group) byName.delete(name);
    group.versions.clear();
  }
  const pages = new LRUCache({ max: 512, dispose: forget });
  function invalidate(clear) {
    snapshots.clear();
    if (clear) pages.clear();
    else for (const group of pages.values()) {
      group.until = 0;
      group.pending = undefined;
    }
  }
  function locate(read, input) {
    const type = read === directoryPage ? "ls" : read === searchPage ? "search" : "stat";
    if (read !== single) {
      input = { offset: 0, limit: 30, ...input };
      if (input.name === undefined) input.path ??= "/";
    }
    const id = JSON.stringify([type, input], ["name", "path", "kind", "query", "text", "offset", "limit"]);
    let group = pages.get(id);
    if (!group) {
      group = { id, input, read, until: 0, versions: new Map() };
      pages.set(id, group);
    }
    return group;
  }
  function record(group, page) {
    forget(group);
    for (const { name, commit } of page.items) {
      if (!commit) continue;
      group.versions.set(name, commit);
      byName.set(name, group);
    }
    group.until = performance.now() + previewLifetime;
    group.expiresAt = Date.now() + previewLifetime;
    snapshots.set(group.id, JSON.stringify(page));
  }
  function refresh(api, group, signal) {
    if (!group.pending) {
      group.until = 0;
      const pending = group.read(api, group.input).then(page => {
        if (group.pending !== pending || pages.peek(group.id) !== group) throw stale();
        record(group, page);
        return page;
      }).finally(() => {
        if (group.pending === pending) group.pending = undefined;
      });
      group.pending = pending;
    }
    return waitFor(group.pending, signal);
  }
  async function list(api, read, { signal, ...input } = {}, reuse = false) {
    signal?.throwIfAborted();
    const group = locate(read, input);
    if (reuse && valid(group)) {
      const data = snapshots.get(group.id);
      if (data) return { ...JSON.parse(data), sessionHit: true, cacheHit: false };
    }
    return structuredClone(await refresh(api, group, signal));
  }
  function remember(name, commit, replace = false) {
    if (!commit || (!replace && byName.has(name))) return;
    if (replace) {
      const previous = byName.get(name);
      // Keep the page association for other names. A subsequent read can
      // recheck the page, without returning a stale listing for this name.
      if (previous && previous.versions.get(name) !== commit) invalidate(false);
    }
    const group = locate(single, { name });
    if (replace) group.pending = undefined;
    if (!group.pending) record(group, { items: [{ name, commit }] });
  }
  async function resolve(api, name, { commit, signal, allowSingle = false }) {
    let group = byName.get(name);
    if (!group && allowSingle) group = locate(single, { name });
    if (!group) throw stale();
    if (!valid(group)) await refresh(api, group, signal);
    const current = group.versions.get(name);
    if (!current || (commit !== undefined && current !== commit)) throw stale();
    return current;
  }
  function current(name) {
    return byName.get(name)?.versions.get(name);
  }
  return { invalidate, list, resolve, remember, current };
}
