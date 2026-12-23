import { positionHint } from "../cache/directory.mjs";
import { whereCapsule, searchCapsules } from "../operations/discovery.mjs";
import { mountPage, virtualPath } from "../operations/mounts.mjs";
import { capsuleName } from "../system/paths.mjs";
import { withSkillApi } from "./remote.mjs";

export function whereSkillCapsule(name, options = {}) {
  const { limit, offset, signal } = options;
  return withSkillApi(process.env, options, api => whereCapsule(api, name, { limit, offset }, { signal }));
}

export function searchSkillCapsules(options = {}) {
  return withSkillApi(process.env, options, api => searchPage(api, options));
}

export function searchPage(api, { path, kind, query, text, limit, offset, signal }) {
  return searchCapsules(api, { path, kind, query, text, limit, offset }, { signal });
}

// By name, prefer the previous location while it is still readable. For
// subsequent pages the caller can pin the resolved path explicitly.
export function readSkillDirectory(options = {}) {
  return withSkillApi(process.env, options, api => directoryPage(api, options));
}

export async function directoryPage(api, { name, path, limit, offset, signal }) {
  if (name !== undefined && path !== undefined) throw new Error("目录查询只能指定 name 或 path 之一");
  async function list(path) {
    const { page, cacheHit } = await mountPage(api, { path, limit, offset }, { signal });
    return { ...page, path, cacheHit };
  }
  if (name === undefined) return list(virtualPath(path ?? "/"));
  const target = capsuleName(name);
  const previous = await positionHint(api, target);
  if (previous) {
    try { return await list(previous); }
    catch (error) { if (error.status !== 404) throw error; }
  }
  const { items } = await whereCapsule(api, target, { limit: 1 }, { signal });
  if (!items.length) throw Object.assign(new Error("胶囊没有可读取的挂载位置"), { status: 404 });
  return list(items[0].path);
}
