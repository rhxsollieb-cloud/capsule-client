import { posix } from "node:path";
import { makeZip } from "client-zip";
import { revalidatedContent } from "../cache/content.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { assertWindowsEntries } from "../system/windowsPaths.mjs";
import { positionMount, virtualPath } from "./mounts.mjs";
import { directoryKinds, documentEntry } from "../../web/capsule-kinds.mjs";

const conflict = (message) => Object.assign(new Error(message), { status: 409 });
const folderName = (name) => name.replace(/\.md$/iu, "");
export const markdownFilename = (name) => /\.md$/iu.test(name) ? name : name + ".md";

// Walk the native directories separately from the virtual mounts. Directory pages carry the commit.
async function filesOf(api, cap, signal) {
  if (!directoryKinds.has(cap.kind)) return [undefined];
  const directories = [""], files = [];
  for (const directory of directories) {
    let offset = 0;
    do {
      signal.throwIfAborted();
      const url = api.path(cap.name, "entries", { directory, limit: 100, offset });
      const page = await api.json(url, "GET", undefined, {}, { signal });
      if (page.commit !== cap.commit) throw conflict(`${cap.name} 已变化，请重新下载`);
      for (const item of page.items) {
        const path = entryPath(item.path);
        if (posix.dirname(path) !== (directory || ".") ||
            !["directory", "file"].includes(item.kind)) throw conflict("原生目录条目无效");
        (item.kind === "directory" ? directories : files).push(path);
      }
      offset += page.items.length;
      if (page.nextOffset == null) {
        if (offset !== page.total) throw conflict("目录列表不完整，请重新下载");
        break;
      }
      if (!page.items.length || page.nextOffset !== offset) throw conflict("目录分页无效");
    } while (true);
  }
  const entry = documentEntry(cap.kind);
  if (entry && !files.includes(entry)) throw conflict(`${cap.name} 缺少正文 ${entry}`);
  return files;
}

async function archiveEntries(api, rows, selected, signal) {
  const folders = new Map(), contents = new Map(), entries = [];
  const groupPaths = new Set();
  const needed = new Set(selected);
  for (const path of needed) {
    const parent = posix.dirname(path);
    if (parent !== "/") needed.add(parent);
  }
  const parents = new Set([...needed].map((path) => posix.dirname(path)));
  for (const row of rows) {
    if (!needed.has(row.path)) continue;
    signal.throwIfAborted();
    const name = capsuleName(row.name);
    if (posix.basename(row.path) !== name) throw conflict("虚拟位置与胶囊名称不一致");
    const parent = row.path === rows[0].path ? "" : folders.get(posix.dirname(row.path));
    if (parent === undefined) throw conflict("虚拟路径缺少上级位置");
    const folder = parent + folderName(name) + "/";
    folders.set(row.path, folder);
    const include = selected.has(row.path);
    if (include && !contents.has(name)) {
      const cap = await api.json(api.path(name), "GET", undefined, {}, { signal });
      if (cap.name !== name || !cap.token || !cap.commit) throw conflict("胶囊身份或版本无效");
      contents.set(name, { cap, files: await filesOf(api, cap, signal) });
    }
    const content = contents.get(name);
    const group = parents.has(row.path) || (include && directoryKinds.has(content.cap.kind) &&
      (content.cap.kind !== "markdown" || content.files.length > 1));
    if (group) {
      if (groupPaths.has(folder)) throw conflict("虚拟路径导出后目录重名，请缩小下载范围");
      groupPaths.add(folder);
    }
    if (!include) continue;
    const { cap, files } = content;
    if (!files.length) entries.push({ name: folder });
    for (const entry of files) {
      const file = cap.kind === "markdown" && entry === "README.md" ? markdownFilename(name) : entry ?? name;
      entries.push({ name: (group ? folder : parent) + file, cap, entry });
    }
  }
  const paths = entries.map(({ name }) => name.replace(/\/$/u, ""));
  if (new Set(paths).size !== paths.length) throw conflict("解压后有同名条目，请缩小下载范围");
  assertWindowsEntries(paths);
  return entries;
}

export async function capsuleArchive(api, { name, path, positionToken, filter = "" }, signal) {
  name = capsuleName(name);
  let rows = [{ name, path: "/" + name }];
  const verify = async () => {
    const position = await positionMount(api, path, { signal });
    if (!positionToken || position.token !== positionToken || position.path !== path)
      throw conflict("虚拟路径已变化，请重新选择下载范围");
    return position;
  };
  if (path) {
    path = virtualPath(path, { root: false });
    rows = (await verify()).items;
    if (posix.basename(path) !== name || rows[0]?.path !== path ||
        rows.some((row) => row.path !== path && !row.path.startsWith(path + "/")))
      throw conflict("下载范围与当前虚拟路径不一致");
  }
  const query = filter.trim().toLowerCase();
  const selected = new Set(rows.filter((row) => row.name.toLowerCase().includes(query)).map((row) => row.path));
  if (!selected.size) throw conflict("没有匹配的胶囊");
  const entries = await archiveEntries(api, rows, selected, signal);
  async function* sources() {
    for (const { name: filename, cap, entry } of entries) {
      signal.throwIfAborted();
      if (!cap) { yield { name: filename }; continue; }
      const { response } = await revalidatedContent(api, cap.name, entry, { signal, expectedToken: cap.token, allowStreaming: true });
      if (!response.body || response.status !== 200) throw conflict(`${cap.name} 原件不完整`);
      yield { name: filename, input: response };
    }
    if (path) await verify();
  }
  return { filename: folderName(name) + ".zip", stream: makeZip(sources()) };
}
