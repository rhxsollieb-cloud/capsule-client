import { action } from "./api.mjs";
import { directoryKinds, formField, node } from "./dom.mjs";
import { canEdit, currentIdentity } from "./permissions.mjs";

export function renameProjection(result) {
  const paths = new Map(result.movedPositions.filter(row => row.from != null).map(({ from, path }) => [from, path]));
  const update = (item) => {
    if (!item) return item;
    const path = paths.has(item.path) ? paths.get(item.path) ?? undefined : item.path;
    if (item.name === result.previousName)
      return { ...item, name: result.name, path, commit: result.commit, token: result.token, permissions: result.permissions };
    return path !== item.path ? { ...item, path } : item;
  };
  return { paths, update };
}

function checkDrafts(draftState, source, target) {
  for (const name of [source, target]) {
    const draft = draftState(name);
    if (draft.saving) throw new Error(`${name} 正在保存，请等保存结果确认后再改名。`);
    if (draft.dirty) throw new Error(`${name} 有未保存的修改，请先保存或处理草稿，再改名。`);
  }
}

export function renameDialog({ dialogs, draftState, finishOffice, onRenamed }, item) {
  const owner = currentIdentity()?.principal?.id;
  const view = dialogs.form("重命名 cap");
  const input = node("input", "property-input");
  input.value = item.name;
  input.required = true;
  input.maxLength = 180;
  input.autocomplete = "off";
  const suffix = item.name.lastIndexOf(".");
  const keepSuffix = suffix > 0 && (!directoryKinds.has(item.kind) || item.kind === "markdown");
  const scope = node("div", "rename-scope");
  const submit = node("button", "button primary", "预览改名");
  submit.type = "submit";
  const office = draftState(item.name).officeEditing;
  const previewLabel = office ? "结束 Office 编辑并预览" : "预览改名";
  view.fields.append(node("strong", "", item.name), formField("新名称 · 全库唯一", input),
    node("p", "property-note", "所有挂载和下级路径会同步改名。历史版本和权限保留，正文中的旧路径需要另行更新。" +
      (keepSuffix ? ` 请保留 ${item.name.slice(suffix)} 后缀。` : "")), scope);
  view.actions.append(submit);
  let preview, pending = false, locked = false;
  const current = () => view.form.isConnected && dialogs.element.open;
  const target = () => input.value.trim().normalize("NFC");
  const reset = () => {
    preview = undefined;
    scope.replaceChildren();
    view.error.textContent = "";
    submit.textContent = previewLabel;
    submit.disabled = pending || locked || !target() || target() === item.name;
  };
  const busy = (value) => {
    pending = value;
    input.disabled = value || locked;
    submit.disabled = value || locked;
    for (const control of view.form.querySelectorAll?.("button[type=button]") || []) control.disabled = value;
  };
  const preventClose = (event) => { if (pending) event.preventDefault(); };
  dialogs.element.addEventListener("cancel", preventClose);
  dialogs.element.addEventListener("close", () => dialogs.element.removeEventListener?.("cancel", preventClose), { once: true });
  input.addEventListener("input", reset);
  view.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending || locked || submit.disabled || !current()) return;
    const to = target();
    if (preview && preview.targetName !== to) { reset(); return; }
    const applying = Boolean(preview);
    busy(true);
    view.error.textContent = "";
    let saved, submitted = false;
    try {
      if (owner !== currentIdentity()?.principal?.id || !canEdit(item)) throw new Error("登录身份或权限已变化，请重新核对。");
      checkDrafts(draftState, item.name, to);
      if (!applying) {
        scope.replaceChildren();
        if (draftState(item.name).officeEditing) await finishOffice(item.name);
        if (!current()) return;
        const result = await action("rename-preview", { name: item.name, to });
        if (!current()) return;
        if (result.name !== item.name || result.targetName !== to || !Array.isArray(result.affectedPositions))
          throw new Error("改名预览与当前名称不匹配，请重新核对。");
        if (item.token && result.token !== item.token)
          throw new Error("此 cap 的版本已变化，请关闭窗口，检查更新后再改名。");
        const rows = result.affectedPositions;
        scope.append(node("p", "dialog-message", rows.length ? `共更新 ${rows.length} 个位置` : "当前没有挂载，改名后可在“全部 cap”查看。"));
        const paths = node("ul", "management-paths");
        for (const row of rows) paths.append(node("li", "mono", row.from == null ? "新增入口 " + row.path
          : row.path == null ? "移除入口 " + row.from : row.from + " → " + row.path));
        if (rows.length) scope.append(paths);
        if (!result.canApply || result.blockedReasons?.length) {
          view.error.textContent = result.blockedReasons?.join("。") || "暂时无法改名，请核对影响范围。";
          submit.textContent = "重新预览";
        } else {
          preview = result;
          submit.textContent = "确认重命名";
        }
        return;
      }
      submitted = true;
      saved = await action("rename", { preview });
      if (!saved.eventId || saved.name !== to || saved.previousName !== item.name || !Array.isArray(saved.movedPositions))
        throw new Error("改名回执不完整");
      locked = true;
    } catch (error) {
      if (!current()) return;
      locked = submitted && (!error.status || error.status >= 500 || error.uncertain || Boolean(error.eventId));
      reset();
      view.error.textContent = error.message + (error.eventId ? ` · 事件 ${error.eventId}` : "") +
        (locked ? "。请在全部 cap 中核对新旧名称，结果未确认前不要重复提交。" : "");
      return;
    } finally { busy(false); }
    if (current()) dialogs.element.close();
    try { await onRenamed(saved); }
    catch (error) { dialogs.onError(new Error(`已改名为 ${saved.name}，界面刷新失败，请检查更新。\n${error.message}`)); }
  });
  reset();
  dialogs.show();
  input.focus?.();
  input.setSelectionRange?.(0, keepSuffix ? suffix : input.value.length);
}
