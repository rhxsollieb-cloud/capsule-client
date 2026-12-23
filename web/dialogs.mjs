import { action, upload } from "./api.mjs";
import { button, directoryKinds, documentEntry, fileKind, formField, kindLabels, node, replace, shortCommit } from "./dom.mjs";
import { capsuleEntry } from "./markdown-paths.mjs";
import { canCreate, canEdit, currentIdentity } from "./permissions.mjs";
import { childPath, destination, mountAt, sharedMountNote } from "./mount-paths.mjs";
import { editLease, leaseMessage, withEditLease } from "./edit-lease.mjs";
import { copyDialog } from "./copy-dialog.mjs";
import { publishCopyDialog } from "./publish-dialog.mjs";

export class Dialogs {
  constructor({ onCreated, onError, onRun, onRevert }) {
    Object.assign(this, { onCreated, onError, onRun, onRevert });
    this.element = document.getElementById("dialog");
  }
  form(title) {
    if (this.element.open) this.element.close();
    const form = node("form", "dialog-form");
    const header = node("div", "dialog-header");
    const heading = node("h2", "", title);
    heading.id = "dialog-title";
    this.element.setAttribute("aria-labelledby", heading.id);
    header.append(heading, button("×", () => this.element.close(), "icon-button"));
    const fields = node("div", "dialog-fields");
    const error = node("p", "error-message dialog-error");
    const actions = node("div", "dialog-actions");
    actions.append(button("取消", () => this.element.close()));
    form.append(header, fields, error, actions);
    replace(this.element, form);
    return { form, fields, error, actions };
  }
  show() { this.element.showModal(); }
  copy(item) { return copyDialog(this, item); }
  publishCopy(draft) { return publishCopyDialog(this, draft); }
  async copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      return true;
    } catch {
      if (this.element.open) throw new Error("剪贴板不可用，请关闭当前对话框后重试");
      const view = this.form("复制路径");
      const value = node("input", "property-input");
      value.readOnly = true;
      value.value = path;
      view.form.addEventListener("submit", (event) => event.preventDefault());
      view.fields.append(formField("虚拟路径", value), node("p", "property-note", "按 Ctrl+C 或 ⌘C 复制选中的路径。"));
      view.actions.replaceChildren(button("关闭", () => this.element.close()));
      this.show();
      value.focus();
      value.select();
      return false;
    }
  }
  upload(cap, entry, onUploaded) {
    if (!canEdit(cap)) { this.onError(new Error("当前身份没有该 cap 的修改权限")); return; }
    const markdown = cap.kind === "markdown";
    const html = cap.kind === "html";
    const view = this.form(markdown ? "上传 Markdown 附件" : html ? "上传 HTML 页面或资源" : "上传原件");
    const lease = editLease();
    this.element.addEventListener("close", () => lease.release(), { once: true });
    const file = node("input", "file-input");
    file.type = "file";
    file.required = true;
    const path = node("input", "property-input");
    path.value = documentEntry(cap.kind) ? "" : entry || "";
    path.required = directoryKinds.has(cap.kind);
    path.placeholder = markdown ? "assets/文件名" : cap.kind === "database" ? "media/文件名" : "相对文件路径";
    let automaticPath;
    file.addEventListener("change", () => {
      if (!file.files[0] || path.value && path.value !== automaticPath) return;
      automaticPath = `${markdown ? "assets/" : cap.kind === "database" ? "media/" : ""}${file.files[0].name}`;
      path.value = automaticPath;
    });
    view.fields.append(node("strong", "", cap.name), formField("选择文件", file));
    if (directoryKinds.has(cap.kind)) view.fields.append(formField("目标相对路径", path));
    if (markdown) view.fields.append(node("p", "property-note", "附件保存到 assets/。在正文使用 ![说明](assets/文件名) 嵌入图片、音频或视频。正文请通过编辑器保存。"));
    if (html) view.fields.append(node("p", "property-note", "请填写页面引用的相对路径，如 assets/app.js 或 pages/detail.html。上传到 index.html 将替换首页。"));
    const submit = node("button", "button primary", "上传并保存版本");
    submit.type = "submit";
    view.actions.append(submit);
    view.form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled || !file.files[0]) return;
      submit.disabled = true;
      submit.textContent = "正在上传…";
      try {
        if (markdown && !capsuleEntry(path.value)?.startsWith("assets/")) throw new Error("Markdown 附件请保存到 assets/ 内，正文通过编辑器修改。");
        if (!await lease.acquire(cap.name, "content")) throw new Error(leaseMessage(lease.state));
        const saved = await upload(cap.name, directoryKinds.has(cap.kind) ? path.value : undefined, file.files[0], cap.token, { lease: lease.requireProof() });
        this.element.close();
        onUploaded(saved);
      } catch (error) {
        view.error.textContent = error.message;
      } finally {
        lease.release();
        submit.disabled = false;
        submit.textContent = "上传并保存版本";
      }
    });
    this.show();
  }
  create(parent = "/") {
    if (!canCreate()) { this.onError(new Error("当前身份没有创建权限")); return; }
    const owner = currentIdentity()?.principal?.id;
    const view = this.form("新建 cap");
    const name = node("input", "property-input");
    name.required = true;
    name.autocomplete = "off";
    const kind = node("select", "property-input");
    for (const [value, label] of Object.entries(kindLabels)) {
      const option = node("option", "", label);
      option.value = value;
      kind.append(option);
    }
    kind.value = "markdown";
    const description = node("textarea", "property-input");
    description.rows = 3;
    description.maxLength = 180;
    const path = node("input", "property-input");
    path.value = parent || "/";
    const original = node("input", "file-input");
    original.type = "file";
    const entryField = node("p", "property-note", "代码以 Skill 创建，包含 SKILL.md 和独立 scripts/cli.mjs。需要协作页面时再添加 scripts/ui.mjs。");
    const htmlField = node("p", "property-note", "可从空白页开始，或选择 HTML 文件作为 index.html。创建后可上传页面和资源。导入完整目录请用 capsule import 本地目录 新名称 --kind html。");
    const fileField = formField("原件（可选）", original);
    const update = () => {
      const html = kind.value === "html";
      entryField.classList.toggle("hidden", kind.value !== "code");
      htmlField.classList.toggle("hidden", !html);
      original.disabled = directoryKinds.has(kind.value) && !html;
      fileField.classList.toggle("hidden", original.disabled);
      original.accept = html ? ".html,.htm,text/html" : "";
      name.placeholder = html ? "例如 课程演示.html" : "例如 产品说明.md";
    };
    kind.addEventListener("change", () => {
      if (kind.value === "html" || original.accept) original.value = "";
      update();
    });
    original.addEventListener("change", () => {
      const file = original.files[0];
      if (file && !name.value && !(kind.value === "html" && /^index\.html?$/iu.test(file.name))) {
        name.value = file.name;
        if (kind.value !== "html") kind.value = fileKind(file.name);
      }
      update();
    });
    view.fields.append(formField("名称 · 全库唯一", name), formField("类别", kind), formField("简介", description), formField("挂载到虚拟路径", path),
      node("p", "property-note", sharedMountNote), entryField, htmlField, fileField);
    const submit = node("button", "button primary", "创建");
    submit.type = "submit";
    view.actions.append(submit);
    view.form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled || !canCreate()) return;
      submit.disabled = true;
      view.error.textContent = "";
      let cap;
      try {
        const input = { name: name.value.trim(), kind: kind.value, description: description.value };
        const file = original.disabled ? undefined : original.files[0];
        const target = await destination(path.value || "/");
        if (!view.form.isConnected || !this.element.open) return;
        if (!canCreate() || owner !== currentIdentity()?.principal?.id) throw new Error("身份或权限已变化，请重新打开新建窗口。");
        cap = await action("create", input);
        if (file) {
          if (owner !== currentIdentity()?.principal?.id) throw new Error("登录身份已变化");
          submit.textContent = "上传原件…";
          const saveFile = (lease) => {
            if (owner !== currentIdentity()?.principal?.id) throw new Error("登录身份已变化");
            return upload(cap.name, documentEntry(input.kind), file, cap.token, { lease });
          };
          cap = input.kind === "html" ? await withEditLease(cap.name, "content", saveFile) : await saveFile();
        }
        if (owner !== currentIdentity()?.principal?.id) throw new Error("登录身份已变化");
        const mountedPath = childPath(target, cap.name);
        await mountAt(cap.name, mountedPath);
        this.element.close();
        this.onCreated(cap, mountedPath);
      } catch (error) {
        if (cap) {
          this.element.close();
          this.onCreated(cap, null);
          this.onError(new Error(`cap 已创建，后续操作未完成：${error.message}。可在“全部 cap”中找到 ${cap.name}。`));
        } else view.error.textContent = error.message;
      } finally {
        submit.disabled = false;
        submit.textContent = "创建";
      }
    });
    update();
    this.show();
  }
  revert(cap, target, hasDraft) {
    if (!canEdit(cap)) { this.onError(new Error("当前身份没有该 cap 的修改权限")); return; }
    const view = this.form("回撤到此版本");
    view.fields.append(node("strong", "", cap.name), node("div", "mono commit-value", target.commit), node("p", "muted", "内容和属性将恢复到此版本，并生成一个新提交。原有历史会保留。"));
    if (hasDraft) view.fields.append(node("p", "error-message", "当前未保存草稿会继续保留，回撤后需要核对基线。"));
    const submit = node("button", "button danger", `回撤到 ${shortCommit(target.commit)}`);
    submit.type = "submit";
    view.actions.append(submit);
    view.form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const result = await withEditLease(cap.name, "content", (lease) => action("revert", { name: cap.name, commit: target.commit, token: cap.token }, { lease }));
        this.element.close();
        this.onRevert(result);
      } catch (error) {
        view.error.textContent = error.message;
        submit.disabled = false;
      }
    });
    this.show();
  }
  run(cap, hasDraft) {
    const view = this.form("在本地运行 Skill CLI");
    view.fields.append(node("strong", "", cap.name), node("p", "mono muted", `${cap.runtime?.engine || "node"} · ${cap.runtime?.entry || "未声明入口"}`));
    const args = node("textarea", "property-input");
    args.rows = 4;
    args.placeholder = "每行一个参数";
    const logCap = node("input", "property-input");
    logCap.disabled = !canCreate();
    logCap.placeholder = "留空仅记录到本地数据库";
    view.fields.append(formField("参数（每行一个）", args), formField("日志数据库 cap（可选）", logCap));
    if (hasDraft) view.fields.append(node("p", "error-message", "本次运行服务端已保存版本，当前草稿不会参与运行。"));
    const submit = node("button", "button primary", "同步并运行");
    submit.type = "submit";
    view.actions.append(submit);
    view.form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.element.close();
      this.onRun(cap, args.value ? args.value.split("\n") : [], logCap.value.trim() || undefined);
    });
    this.show();
  }
  agent() {
    const view = this.form("Agent 操作入口");
    view.fields.append(node("p", "muted", "Agent 通过客户端 CLI 调用同一套业务能力。代码同步和执行发生在本地客户端。"), node("pre", "run-output", "node src/cli.mjs ls /\nnode src/cli.mjs read 产品说明.md\nnode src/cli.mjs query 运行资料 --sql 'SELECT * FROM cap_run_logs'\nnode src/cli.mjs run 工具名称\nnode src/cli.mjs events"));
    this.show();
  }
}
