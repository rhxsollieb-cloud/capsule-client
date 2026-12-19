import { posix } from "node:path";
import { whereCapsule } from "./discovery.mjs";
import { positionMount, sameMount, virtualPath } from "./mounts.mjs";
import { capsuleName } from "../system/paths.mjs";

const failure = (message, status, code) => Object.assign(new Error(message), { status, code });
const invalid = () => failure("位置查询返回无效结果，无法核对挂载范围", 502, "INVALID_RESPONSE");

function validPath(path, name) {
  try { return virtualPath(path, { root: false }) === path && posix.basename(path) === name; }
  catch { return false; }
}

// Page the visible paths only. A changed total or repeated path cannot prove the scope.
async function visiblePaths(api, name) {
  const paths = new Set();
  let total;
  do {
    const offset = paths.size;
    const page = await whereCapsule(api, name, { limit: 100, offset });
    if (!Number.isSafeInteger(page?.total) || page.total < 0 || page.total > 100000 || !Array.isArray(page.items) ||
        page.items.length !== Math.min(100, page.total - offset) ||
        page.nextOffset !== (offset + 100 < page.total ? offset + 100 : null)) throw invalid();
    total ??= page.total;
    if (page.total !== total) throw failure("挂载范围已变化，请重新预演", 409, "VERSION_CONFLICT");
    for (const row of page.items) {
      if (row?.name !== name || !validPath(row.path, name) || paths.has(row.path)) throw invalid();
      paths.add(row.path);
    }
  } while (paths.size < total);
  return paths;
}

async function targetAliases(api, path) {
  const parent = posix.dirname(path);
  if (parent === "/") return [];
  const parents = await visiblePaths(api, posix.basename(parent));
  if (!parents.delete(parent)) throw failure("目标父位置不存在或不可见", 404, "MOUNT_NOT_FOUND");
  return [...parents].map((other) => posix.join(other, posix.basename(path)));
}

export async function inspectMount(api, path) {
  const position = await positionMount(api, path);
  const aliases = position?.aliases === undefined ? [] : position.aliases;
  const name = posix.basename(path);
  if (position?.path !== path || typeof position.token !== "string" || !position.token ||
      !Array.isArray(position.items) || !Array.isArray(aliases) ||
      new Set(aliases).size !== aliases.length || aliases.some((other) =>
        !validPath(other, name) || other === path || !sameMount(path, other))) throw invalid();
  const paths = new Set();
  for (const row of position.items) {
    if (!validPath(row?.path, row?.name) || paths.has(row.path) ||
        (row.path !== path && !row.path.startsWith(path + "/"))) throw invalid();
    paths.add(row.path);
  }
  if (!paths.has(path)) throw invalid();
  return { ...position, aliases };
}

export async function previewMount(api, input) {
  const path = virtualPath(input.path, { root: false });
  const name = capsuleName(input.name);
  if (posix.basename(path) !== name) throw failure("挂载末段必须等于胶囊名", 400, "BAD_REQUEST");
  if (posix.dirname(path).split("/").includes(name)) throw failure("不能挂载到自身或下级", 400, "BAD_REQUEST");
  const [existing, aliases] = await Promise.all([visiblePaths(api, name), targetAliases(api, path)]);
  return {
    dryRun: true, name, path, alreadyMounted: existing.has(path), targetAliases: aliases,
    warning: "挂载会在目标父胶囊的所有入口显示该胶囊和已有下级。预演仅列可见入口，提交时再检查权限和循环。",
  };
}

export async function previewUnmount(api, path) {
  const { token, items, aliases } = await inspectMount(api, path);
  return {
    dryRun: true, path, token, aliases, affected: items.length, items,
    warning: "断开此父子关系会移除同一父胶囊所有入口下的对应路径。胶囊、下级关系和其他父级的挂载保留。",
  };
}

export async function previewMove(api, path, to) {
  if (sameMount(path, to)) throw failure("源和目标属于同一挂载关系", 400, "BAD_REQUEST");
  const [{ token, items, aliases }, targets] = await Promise.all([inspectMount(api, path), targetAliases(api, to)]);
  const parent = posix.basename(posix.dirname(to));
  if (items.some(({ name }) => name === parent)) throw failure("目标父胶囊不能是自身或其下级", 400, "BAD_REQUEST");
  return {
    dryRun: true, path, to, token, aliases, targetAliases: targets, affected: items.length,
    items: items.map((item) => ({ name: item.name, from: item.path, path: to + item.path.slice(path.length) })),
    warning: "移动影响源和目标父胶囊的所有入口。items 只列指定路径的子树，其他可见入口见 aliases 和 targetAliases。",
  };
}
