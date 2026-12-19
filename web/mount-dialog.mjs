import { action } from "./api.mjs";
import { formField, node } from "./dom.mjs";
import { childPath, destination, mountAt, parentPath, sharedMountNote, sourcePosition } from "./mount-paths.mjs";
import { canEdit, currentIdentity } from "./permissions.mjs";

function showPaths(scope, heading, paths) {
  const list = node("ul", "management-paths");
  for (const path of paths) list.append(node("li", "mono", path));
  scope.append(node("p", "dialog-message", heading), list);
}

export function showSource(scope, position) {
  showPaths(scope, `将断开同一父子关系的 ${position.roots.length} 个可见入口`, position.roots);
  const count = position.items.length - 1;
  if (count) scope.append(node("p", "dialog-message", `当前入口下的 ${count} 个下级位置将随入口一起移出。所有下级仍挂在此 cap 下，操作需要对它们有修改权限。`));
}

async function showTarget(scope, parent, name) {
  const target = childPath(parent, name);
  if (parent === "/") return showPaths(scope, "将挂载到根目录", [target]);
  const parentName = parent.split("/").at(-1);
  const page = await action("where", { name: parentName, limit: 50, offset: 0 });
  if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 1 ||
      page.items.some(row => row.name !== parentName || !row.path?.endsWith("/" + parentName)))
    throw new Error("无法核对目标父节点的挂载位置，请刷新后重试。");
  const paths = new Set([target, ...page.items.map(row => childPath(row.path, name))]);
  if (paths.size > page.total || (page.nextOffset == null && paths.size !== page.total))
    throw new Error("目标父节点位置已变化，请刷新后重试。");
  const more = paths.size < page.total ? `，下方列出其中 ${paths.size} 个` : "";
  showPaths(scope, `将在目标父 cap 的全部 ${page.total} 个可见入口下显示${more}`, paths);
}

export function mountDialog({ dialogs, onMounted }, item, moving) {
  const owner = currentIdentity()?.principal?.id;
  const verb = moving ? "移动挂载" : "新增挂载";
  const view = dialogs.form(verb);
  const parent = node("input", "property-input");
  parent.required = true;
  parent.autocomplete = "off";
  parent.placeholder = "输入现有父路径，根目录填 /";
  const scope = node("div", "rename-scope");
  const submit = node("button", "button primary");
  submit.type = "submit";
  view.fields.append(node("strong", "", item.name));
  if (moving) view.fields.append(node("p", "mono dialog-message", item.path));
  view.fields.append(formField("目标父路径", parent), node("p", "property-note",
    (moving ? "将断开原父子关系，其他父 cap 下的入口保留。" : "已有挂载保留。") + sharedMountNote), scope);
  view.actions.append(submit);
  let preview, pending = false, locked = false;
  const current = () => view.form.isConnected && dialogs.element.open;
  const authorize = () => {
    if (!canEdit(item) || currentIdentity()?.principal?.id !== owner) throw new Error("登录身份或权限已变化，请重新打开窗口。");
  };
  function update() {
    submit.textContent = preview ? "确认" + verb : "预览" + verb;
    parent.disabled = pending || locked;
    submit.disabled = pending || locked || !parent.value.trim();
    for (const control of view.form.querySelectorAll?.("button[type=button]") || []) control.disabled = pending;
  }
  function reset() {
    preview = undefined;
    scope.replaceChildren();
    view.error.textContent = "";
    update();
  }
  const preventClose = event => { if (pending) event.preventDefault(); };
  dialogs.element.addEventListener("cancel", preventClose);
  dialogs.element.addEventListener("close", () => dialogs.element.removeEventListener?.("cancel", preventClose), { once: true });
  parent.addEventListener("input", reset);
  view.form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!current() || submit.disabled || pending || locked) return;
    if (preview && preview.input !== parent.value) { reset(); return; }
    pending = true;
    view.error.textContent = "";
    update();
    let submitted = false;
    try {
      authorize();
      if (!preview) {
        const input = parent.value;
        const target = await destination(input);
        const parts = target.split("/");
        if (parts.includes(item.name)) throw new Error("目标不能是该 cap 或其下级。");
        if (item.path && parentPath(item.path).split("/").at(-1) === parts.at(-1))
          throw new Error("所选目标与当前位置属于同一父节点，已共享此挂载。");
        const source = moving ? await sourcePosition(item) : undefined;
        if (source?.items.some(row => row.name === parts.at(-1))) throw new Error("不能移入该 cap 的下级。");
        if (!moving && !canEdit(await action("stat", { name: item.name }))) throw new Error("当前 cap 只读。");
        if (!current()) return;
        if (source) showSource(scope, source);
        await showTarget(scope, target, item.name);
        if (!current()) return;
        authorize();
        preview = { path: childPath(target, item.name), token: source?.token, input };
        return;
      }
      submitted = true;
      if (moving) {
        const result = await action("move", { path: item.path, to: preview.path, token: preview.token });
        if (result?.path !== preview.path) throw new Error("移动回执与目标不符");
      } else await mountAt(item.name, preview.path);
      locked = true;
    } catch (error) {
      locked = submitted && (!error.status || error.status >= 500 || error.uncertain || Boolean(error.eventId));
      reset();
      view.error.textContent = error.message + (error.eventId ? " · 事件 " + error.eventId : "") +
        (locked ? "。请核对原位置和目标，结果未知时不要重复提交。" : "");
      return;
    } finally { pending = false; update(); }
    if (current()) dialogs.element.close();
    try { await onMounted(item, preview.path, moving); }
    catch (error) { dialogs.onError(new Error(`已${verb}，请刷新目录核对。${error.message}`)); }
  });
  reset();
  dialogs.show();
  parent.focus?.();
}
