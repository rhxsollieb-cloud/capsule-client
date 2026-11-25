import { action, upload } from "./api.mjs";
import { formField, kindLabels, node } from "./dom.mjs";
import { withEditLease } from "./edit-lease.mjs";
import { canCreate, currentIdentity } from "./permissions.mjs";

const unconfirmed = (error) => !error.status || error.status >= 500 || error.uncertain || error.code === "PUBLISH_PENDING";
const reason = (error) => `${error.message}${error.eventId ? ` · 事件 ${error.eventId}` : ""}`;

function savedRecord(record, name, kind) {
  if (record?.name !== name || record.kind !== kind || typeof record.token !== "string" || !record.token)
    throw new Error("发布回执未确认，请先核对知识库中的结果");
  return record;
}

async function destination(value) {
  const path = value.trim().normalize("NFC");
  if (!path.startsWith("/")) throw new Error("请输入已有的目标路径，知识库根目录请填 /");
  const parent = path.replace(/\/+$/u, "").split("/").map((part) => part.trim()).join("/") || "/";
  if (parent !== "/") {
    await action("ls", { path: parent, limit: 1 });
    const target = await action("stat", { name: parent.split("/").at(-1) });
    if (target.permissions?.edit === false) throw new Error("所选父位置只读，请选择可编辑的挂载位置");
  }
  return parent;
}

async function mountConfirmed(name, path) {
  let position;
  try { position = await action("position", { path }); }
  catch (error) { if (error.status === 404) return false; throw error; }
  if (position?.path !== path || !position.items?.some((item) => item.name === name && item.path === path))
    throw new Error("原挂载位置无法确认，请先核对知识库中的结果");
  return true;
}

export function publishCopyDialog(dialogs, { parentPath, name: suggested, kind, description: summary = "", file, onPublished }) {
  if (!canCreate()) throw new Error("当前身份没有发布副本的权限");
  const owner = currentIdentity()?.principal?.id;
  const authorize = () => {
    if (!canCreate() || currentIdentity()?.principal?.id !== owner) throw new Error("登录身份或权限已变化，请关闭后重新准备副本");
  };
  if (dialogs.element.open) throw new Error("请先处理当前对话框，再发布副本");
  const view = dialogs.form("发布副本");
  const name = node("input", "property-input");
  name.required = true;
  name.autocomplete = "off";
  name.maxLength = 180;
  name.value = suggested;
  const parent = node("input", "property-input");
  parent.required = true;
  parent.placeholder = "输入已有路径，根目录填 /";
  parent.value = parentPath ?? "";
  const category = node("input", "property-input");
  category.value = kindLabels[kind];
  category.readOnly = true;
  const description = node("textarea", "property-input");
  description.rows = 2;
  description.maxLength = 180;
  description.value = summary;
  const status = node("p", "property-note");
  status.setAttribute("role", "status");
  view.fields.append(formField("名称 · 全库唯一", name), formField("类别", category),
    formField("简介", description), formField("挂载到虚拟路径", parent),
    node("p", "property-note", `来自 Skill 的副本 · ${file.name}`), status);
  const submit = node("button", "button primary", "发布副本");
  submit.type = "submit";
  view.actions.append(submit);

  let cap, uploaded = false, pendingCreate, pendingUpload, attemptedUpload = false, mountTarget, busy = false;
  const cancel = (event) => { if (busy) event.preventDefault(); };
  dialogs.element.addEventListener("cancel", cancel);
  dialogs.element.addEventListener("close", () => dialogs.element.removeEventListener("cancel", cancel), { once: true });

  function update() {
    submit.disabled = busy;
    name.disabled = description.disabled = Boolean(busy || cap || pendingCreate);
    parent.disabled = Boolean(busy || mountTarget);
    for (const control of view.form.querySelectorAll("button[type=button]")) control.disabled = busy;
    if (!busy) submit.textContent = pendingCreate ? "核对创建结果" : mountTarget ? "核对挂载结果" : uploaded ? "继续挂载"
      : pendingUpload ? "核对上传结果" : cap ? "继续上传原件" : "发布副本";
  }

  async function createCopy() {
    authorize();
    const proposed = name.value.trim().normalize("NFC");
    if (!proposed) throw new Error("请输入副本名称");
    status.textContent = "正在创建知识库副本…";
    try { cap = savedRecord(await action("create", { name: proposed, kind, description: description.value }), proposed, kind); }
    catch (error) {
      if (unconfirmed(error)) pendingCreate = { name: proposed, eventId: error.eventId };
      throw error;
    }
  }

  async function confirmCreation() {
    if (!pendingCreate.eventId) {
      let exists = false;
      try { exists = (await action("stat", { name: pendingCreate.name })).name === pendingCreate.name; }
      catch (error) { if (error.status !== 404) throw error; }
      throw new Error(exists
        ? `发现同名胶囊 ${pendingCreate.name}，请在“全部 cap”核对原操作后继续。`
        : `还未查到 ${pendingCreate.name}，请稍后再次核对创建结果。`);
    }
    const event = await action("event", { id: pendingCreate.eventId });
    if (event.status === "succeeded") {
      cap = savedRecord(event.result, pendingCreate.name, kind);
      pendingCreate = undefined;
    } else if (["failed", "conflict"].includes(event.status)) {
      pendingCreate = undefined;
      throw new Error("原创建操作已结束。可调整名称和目标后重新发布。");
    } else throw new Error("原创建操作尚待确认，请稍后再次核对");
  }

  async function saveOriginal() {
    if (pendingUpload) {
      const event = await action("event", { id: pendingUpload });
      if (event.status === "succeeded") {
        cap = savedRecord(event.result, cap.name, kind);
        uploaded = true;
        return;
      }
      if (!["failed", "conflict"].includes(event.status)) throw new Error("原件提交尚待确认，请稍后继续");
      pendingUpload = undefined;
    }
    if (attemptedUpload && (await action("stat", { name: cap.name })).token !== cap.token)
      throw new Error(`知识库副本 ${cap.name} 的版本已变化，请先核对已保存的原件`);
    status.textContent = "正在上传副本原件…";
    attemptedUpload = true;
    const entry = kind === "markdown" ? "README.md" : undefined;
    try {
      authorize();
      const reply = await withEditLease(cap.name, "content", (lease) => {
        authorize();
        return upload(cap.name, entry, file, cap.token, { lease });
      });
      cap = savedRecord(reply, cap.name, kind);
      uploaded = true;
    } catch (error) {
      if (unconfirmed(error)) pendingUpload = error.eventId;
      throw error;
    }
  }

  view.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    view.error.textContent = "";
    update();
    let path;
    try {
      authorize();
      if (pendingCreate) await confirmCreation();
      const parentPath = mountTarget ? undefined : await destination(parent.value);
      if (!cap) await createCopy();
      if (!uploaded) await saveOriginal();
      else if ((await action("stat", { name: cap.name })).token !== cap.token)
        throw new Error(`知识库副本 ${cap.name} 的版本已变化，请先核对已保存的原件`);
      path = mountTarget || `${parentPath === "/" ? "" : parentPath}/${cap.name}`;
      if (!mountTarget || !await mountConfirmed(cap.name, path)) {
        if (mountTarget) await destination(path.slice(0, path.lastIndexOf("/")) || "/");
        authorize();
        status.textContent = `正在挂载到 ${path}…`;
        try {
          const result = await action("mount", { name: cap.name, path });
          if (result?.name !== cap.name || result.path !== path) throw new Error("挂载回执未确认，请核对原目标");
        }
        catch (error) { if (unconfirmed(error)) mountTarget = path; else mountTarget = undefined; throw error; }
      }
      authorize();
    } catch (error) {
      status.textContent = pendingCreate ? "创建结果待核对。" : uploaded ? `原件已上传到 ${cap.name}，等待挂载。`
        : cap ? `已创建 ${cap.name}，可继续上传原件。` : "";
      view.error.textContent = reason(error);
      return;
    } finally {
      busy = false;
      update();
    }
    dialogs.element.close();
    Promise.resolve().then(() => onPublished?.(cap, path)).catch(dialogs.onError);
  });
  dialogs.show();
}
