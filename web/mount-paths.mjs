import { action } from "./api.mjs";
import { canEdit } from "./permissions.mjs";

export const parentPath = path => path.slice(0, path.lastIndexOf("/")) || "/";
export const childPath = (parent, name) => (parent === "/" ? "" : parent) + "/" + name;
export const sharedMountNote = "同一父 cap 的所有入口共享下级。挂载后，这些入口都会显示该 cap 和它的下级。";

export async function mountAt(name, path) {
  const result = await action("mount", { name, path });
  if (result?.name !== name || result.path !== path) throw new Error("挂载回执未确认，请核对原目标");
  return result;
}

async function writableParent(parent) {
  if (parent === "/") return;
  const name = parent.split("/").at(-1);
  const target = await action("stat", { name });
  if (!target || (target.name != null && target.name !== name)) throw new Error("无法核对父节点，请刷新后重试。");
  if (!canEdit(target)) throw new Error("所选父位置只读，请选择可编辑的挂载位置");
}

export async function destination(value) {
  const path = value.trim().normalize("NFC");
  if (path === "/") return path;
  const parts = path.replace(/\/$/u, "").split("/").slice(1).map(part => part.trim());
  if (!path.startsWith("/") || !parts.length || parts.some(part => !part || part === "." || part === ".." || part.includes("\\")))
    throw Object.assign(new Error("请输入已有的目标路径，知识库根目录请填 /"), { status: 400 });
  const parent = "/" + parts.join("/");
  await action("ls", { path: parent, limit: 1 });
  await writableParent(parent);
  return parent;
}

export async function sourcePosition(item) {
  const [position] = await Promise.all([
    action("position", { path: item.path }),
    writableParent(parentPath(item.path)),
  ]);
  if (position?.path !== item.path || typeof position.token !== "string" || !position.token ||
      !Array.isArray(position.items) || !position.items.some(row => row.name === item.name && row.path === item.path) ||
      position.items.some(row => row.path !== item.path && !row.path?.startsWith(item.path + "/")))
    throw new Error("当前位置已变化，请刷新后重新选择。");
  if (position.items.some(row => !canEdit(row))) throw new Error("此 cap 或下级只读，无法修改挂载。");
  if (position.aliases != null && !Array.isArray(position.aliases)) throw new Error("无法核对共享入口。");
  const roots = new Set([item.path]);
  const suffix = "/" + parentPath(item.path).split("/").at(-1) + "/" + item.name;
  for (const path of position.aliases || []) {
    if (path === item.path) continue;
    if (typeof path !== "string" || !path.startsWith("/") || !path.endsWith(suffix) || parentPath(item.path) === "/")
      throw new Error("共享挂载位置无法确认，请刷新后重新选择。");
    roots.add(path);
  }
  return { ...position, roots: [...roots] };
}

// A parent cap has the same children at every entry. Match a named
// parent-child pair, or only the first segment for a root mount.
export function branchUpdate(from, to) {
  const parts = from.split("/");
  const root = parts.length === 2;
  const edge = "/" + parts.slice(-2).join("/");
  return item => {
    if (!item?.path) return item;
    const path = item.path + "/";
    const offset = root ? (path.startsWith(from + "/") ? 0 : -1) : path.indexOf(edge + "/");
    if (offset < 0) return item;
    const suffix = item.path.slice(offset + (root ? from.length : edge.length));
    return { ...item, path: to ? to + suffix : undefined };
  };
}
