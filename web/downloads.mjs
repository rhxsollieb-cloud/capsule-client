import { action, contentUrl, sessionUrl } from "./api.mjs";
import { directoryKinds, formField, node } from "./dom.mjs";

export function originalName(cap, entry) {
  if (cap.kind === "markdown" && (!entry || entry === "README.md"))
    return /\.md$/iu.test(cap.name) ? cap.name : cap.name + ".md";
  return entry?.split("/").at(-1) || cap.name;
}

export function downloadItems(cap, entry, merge) {
  const items = [];
  if (!directoryKinds.has(cap.kind) || entry || cap.kind === "markdown") {
    const body = cap.kind === "markdown" && (!entry || entry === "README.md");
    items.push({ label: body ? "下载 Markdown" : "下载原件", icon: "download",
      href: contentUrl(cap.name, body ? "README.md" : entry, true), download: originalName(cap, entry) });
  }
  if (directoryKinds.has(cap.kind)) items.push({
    label: "下载胶囊 ZIP", icon: "download", href: sessionUrl("/ui/archive", { name: cap.name }), download: "",
  });
  if (cap.path && cap.hasChildren !== false) items.push({
    label: "按虚拟路径合并下载…", icon: "download", action: merge,
  });
  return items;
}

export async function mergeDialog(dialogs, item) {
  const view = dialogs.form("按虚拟路径合并下载");
  const controller = new AbortController();
  dialogs.element.addEventListener("close", () => controller.abort(), { once: true });
  const scope = node("p", "dialog-message archive-scope", item.path);
  const filter = node("input", "property-input");
  filter.type = "search";
  filter.placeholder = "留空下载整条分支，例如输入“知识版”只下载各讲知识版";
  const count = node("strong", "", "正在读取虚拟路径…");
  count.setAttribute("aria-live", "polite");
  const list = node("ol", "archive-list");
  const download = node("a", "button primary", "下载 ZIP");
  download.download = "";
  download.hidden = true;
  view.fields.append(scope, formField("按胶囊名称筛选", filter), count, list,
    node("p", "property-note", "保留以上位置的目录层级、已保存的原件和附件。同一胶囊挂在多处时，每个位置都保留一份。"));
  view.actions.append(download);
  view.form.addEventListener("submit", (event) => { event.preventDefault(); if (!download.hidden) download.click(); });
  download.addEventListener("click", () => dialogs.element.close());
  dialogs.show();
  filter.focus();
  try {
    const position = await action("position", { path: item.path }, { signal: controller.signal });
    if (controller.signal.aborted || !view.form.isConnected) return;
    const render = () => {
      const query = filter.value.trim().toLowerCase();
      const matches = position.items.filter(({ name }) => name.toLowerCase().includes(query));
      count.textContent = `将下载 ${matches.length} / ${position.items.length} 个位置`;
      list.replaceChildren(...matches.map(({ path }) => node("li", "", path.slice(item.path.lastIndexOf("/") + 1))));
      download.hidden = !matches.length;
      download.href = sessionUrl("/ui/archive", { path: item.path, name: item.name, position: position.token, filter: query });
    };
    filter.addEventListener("input", render);
    render();
  } catch (error) {
    if (controller.signal.aborted) return;
    count.textContent = "无法读取完整分支";
    view.error.textContent = error.message;
  }
}
