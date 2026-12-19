import { action } from "./api.mjs";
import { formField, node } from "./dom.mjs";
import { canEdit, canManage, currentIdentity } from "./permissions.mjs";
import { mountDialog, showSource } from "./mount-dialog.mjs";
import { sourcePosition } from "./mount-paths.mjs";
import { renameDialog } from "./rename-dialog.mjs";
import { withEditLease } from "./edit-lease.mjs";

export class LibraryManagement {
  constructor({ dialogs, draftState, onMounted, onUnlinked, onPending, onRenamed, finishOffice }) {
    Object.assign(this, { dialogs, draftState, onMounted, onUnlinked, onPending, onRenamed, finishOffice });
  }
  async open(operation, item) {
    if (!canEdit(item)) { this.dialogs.onError(new Error("当前身份没有该 cap 的修改权限")); return; }
    if (operation === "rename") return renameDialog(this, item);
    if ((operation === "move" || operation === "unlink") && !item.path) return;
    if (operation === "mount" || operation === "move") return mountDialog(this, item, operation === "move");
    if (operation === "delete" && !canManage()) { this.dialogs.onError(new Error("只有管理员可以清除整个 cap")); return; }
    if (operation !== "delete" && operation !== "unlink") throw new Error("未知的节点操作");
    const owner = currentIdentity()?.principal?.id;
    const removing = operation === "delete";
    const view = this.dialogs.form(removing ? "清除整个 cap" : "断开挂载");
    view.fields.append(node("strong", "", item.name));
    const loading = node("p", "dialog-message", "正在核对影响范围…");
    view.fields.append(loading);
    this.dialogs.show();
    try {
      const preview = removing ? await action("removal", { name: item.name }) : await sourcePosition(item);
      if (!view.form.isConnected || !this.dialogs.element.open) return;
      loading.remove();
      if (removing && this.removalFields(view, preview, item)) return;
      if (!removing) {
        showSource(view.fields, preview);
        view.fields.append(node("p", "dialog-message", "仅断开这条挂载关系。其他父 cap 下的入口、所有下级关系、内容、版本和本地草稿均保留。可从“全部 cap”重新挂载。"));
      }
      const confirmation = node("input", "property-input");
      confirmation.autocomplete = "off";
      confirmation.required = true;
      confirmation.setAttribute("aria-label", "输入完整 cap 名称确认");
      if (removing) view.fields.append(formField("输入完整 cap 名称确认清除", confirmation));
      const submit = node("button", "button danger", removing ? "清除 cap" : "断开挂载");
      let submitted = false;
      submit.type = "submit";
      submit.disabled = removing;
      confirmation.addEventListener("input", () => { submit.disabled = submitted || confirmation.value !== item.name; });
      view.actions.append(submit);
      view.form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (submitted || submit.disabled || !view.form.isConnected || !this.dialogs.element.open || removing && confirmation.value !== item.name) return;
        if (owner !== currentIdentity()?.principal?.id || !canEdit(item) || removing && !canManage()) {
          view.error.textContent = "登录身份或权限已变化，请重新核对。";
          return;
        }
        if (removing && this.draftState(item.name).saving) {
          view.error.textContent = "此 cap 仍有保存请求进行中，请等待确认后重新核对。";
          return;
        }
        submitted = true;
        submit.disabled = true;
        confirmation.disabled = true;
        view.error.textContent = "";
        try {
          const result = removing ? await withEditLease(item.name, "content", (lease) => action("delete", {
            name: item.name, token: preview.token, mountsToken: preview.mountsToken,
          }, { lease })) : await action("unmount", { path: item.path, token: preview.token });
          if (!removing && (result?.path !== item.path || result.removed !== true)) throw new Error("断开挂载回执未确认");
          if (view.form.isConnected) this.dialogs.element.close();
          if (removing) this.onPending(result);
          else await this.onUnlinked(item);
        } catch (error) {
          if (view.form.isConnected) view.error.textContent = `${error.message}${error.eventId ? ` · 事件 ${error.eventId}` : ""}。请重新核对实际状态后再操作。`;
          if (removing && error.eventId) this.onPending({ id: error.eventId, name: item.name, type: "delete", status: "pending" });
        }
      });
    } catch (error) {
      if (view.form.isConnected) { loading.remove(); view.error.textContent = error.message; }
    }
  }
  removalFields(view, preview, item) {
    if (preview.name !== item.name) throw new Error("清除预览与所选 cap 不一致");
    view.fields.append(node("p", "dialog-message", "将删除此 cap 的全部内容、独立 Git 历史及以下所有挂载。清除无法通过版本回撤恢复。"));
    const paths = node("ul", "management-paths");
    for (const mount of preview.mounts) paths.append(node("li", "mono", mount.path || mount.name));
    view.fields.append(paths.children.length ? paths : node("p", "dialog-message", "此 cap 当前没有虚拟路径挂载。"));
    const draft = this.draftState(item.name);
    if (draft.dirty) view.fields.append(node("p", "error-message dialog-message", "此 cap 有未保存的本地草稿，清除成功后这些草稿也将移除。"));
    const reasons = [...(preview.blockedReasons || [])];
    if (preview.blockedBy?.length) reasons.push(`以下子挂载属于其他 cap，请先移动或断开：${preview.blockedBy.map((mount) => mount.path || mount.name).join("、")}`);
    if (draft.saving) reasons.push("此 cap 的保存仍在进行中，请等待确认后重新核对。");
    for (const reason of reasons) view.fields.append(node("p", "error-message dialog-message", reason));
    return reasons.length > 0;
  }
}
