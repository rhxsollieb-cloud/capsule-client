import { action } from "./api.mjs";
import { attachHtmlAccess } from "./html-access.mjs";
import { button, node, replace, shortCommit } from "./dom.mjs";
import { canEdit } from "./permissions.mjs";

function release(id) {
  if (id) void action("html-close", { id }, { keepalive: true }).catch(() => {
    // Closed tabs and rotated sessions are also covered by the local expiry timer.
  });
}

export class HtmlPreview {
  constructor(container, cap, entry, { draft, onSource, onReload, onChange, onError }) {
    Object.assign(this, { cap, entry, onSource, onReload, onChange, onError });
    this.draft = draft?.dirty ? draft : undefined;
    this.token = this.draft?.baseToken ?? cap.token;
    this.commit = this.draft?.baseCommit ?? cap.commit;
    this.surface = node("div", "html-preview");
    this.notice = node("div", "editor-notice");
    this.notice.setAttribute("role", "status");
    this.stage = node("div", "html-stage");
    this.surface.append(this.notice, this.stage);
    replace(container, this.surface);
    this.showNotice();
    this.onHide = event => { if (!event.persisted) this.destroy(); };
    globalThis.window?.addEventListener("pagehide", this.onHide);
  }

  async open() {
    this.loading = true;
    replace(this.stage, node("p", "loading", "正在打开 HTML 页面…"));
    const { name } = this.cap;
    try {
      const preview = await action("html-open", {
        name, entry: this.entry, token: this.token, ...(this.draft ? { body: this.draft.body } : {}),
      });
      if (this.destroyed) { release(preview.id); return; }
      if (preview.empty) {
        const box = node("div", "html-empty");
        box.append(node("p", "", this.entry + " 还没有内容。"));
        this.emptyEdit = button("编辑 HTML 源码", () => this.onSource(true));
        this.emptyEdit.hidden = !canEdit(this.cap);
        box.append(this.emptyEdit);
        replace(this.stage, box);
        return;
      }
      this.id = preview.id;
      const frame = this.frame = node("iframe", "html-frame");
      frame.title = name + " · " + this.entry;
      frame.setAttribute("sandbox", "allow-scripts");
      frame.referrerPolicy = "no-referrer";
      this.stopAccess = attachHtmlAccess(frame, {
        id: preview.id, source: name, entry: this.entry, commit: this.commit, draft: Boolean(this.draft),
      });
      frame.src = preview.url;
      replace(this.stage, frame);
      this.timer = setInterval(() => this.renew(), 5 * 60 * 1000);
    } catch (error) {
      if (this.destroyed) return;
      this.error = error;
      replace(this.stage, node("p", "error-message file-empty", error.message));
      this.onError(error);
    } finally {
      this.loading = false;
      if (!this.destroyed) this.onChange();
    }
  }

  async renew() {
    try {
      await action("html-renew", { id: this.id });
      if (!this.destroyed && this.renewError) { this.renewError = null; this.showNotice(); }
    } catch (error) {
      if (this.destroyed) return;
      this.renewError = error;
      this.showNotice();
      if ([401, 403, 410].includes(error.status)) {
        clearInterval(this.timer);
        this.stopAccess?.();
      }
    }
  }

  showNotice() {
    replace(this.notice);
    if (this.cap.token !== this.token) {
      this.notice.append(node("span", "remote-notice", this.draft
        ? "已发布新版本。当前草稿仍基于旧版，请回到源码核对。"
        : "已发布新版本。重新载入会清除当前页面的交互状态。"));
      if (!this.draft) this.notice.append(button("载入新版本", this.onReload, "button ghost"));
    } else if (this.renewError) {
      this.notice.append(node("span", "error-message", this.renewError.message), button("重新打开", this.onReload, "button ghost"));
    } else if (this.draft) this.notice.append(node("span", "", "正在预览未保存的源码草稿"));
  }

  refresh(cap) {
    const changed = cap.token !== this.cap.token;
    this.cap = cap;
    if (this.emptyEdit) this.emptyEdit.hidden = !canEdit(cap);
    if (changed) this.showNotice();
    if (cap.permissions?.read === false) this.deny();
  }

  deny() {
    this.destroy();
    replace(this.notice);
    replace(this.stage, node("p", "error-message file-empty", "当前身份无法预览此页面。"));
  }

  controlsInfo() {
    if (this.destroyed) return { state: "error", statusText: "预览已关闭" };
    const edit = canEdit(this.cap);
    return {
      state: this.error ? "error" : this.loading ? "loading" : this.draft ? "dirty" : "clean",
      statusText: this.error ? "预览失败" : this.loading ? "正在打开" : this.draft ? "未保存" : "已保存",
      detail: "HTML 预览 · " + shortCommit(this.commit),
      mode: "read", modeTitle: edit ? "占用并编辑 HTML 源码" : "查看 HTML 源码",
      toggleMode: () => this.onSource(edit),
      moreItems: [
        edit && { label: "只读查看 HTML 源码", icon: "code", action: () => this.onSource(false) },
        this.frame && this.stage.requestFullscreen && { label: "全屏预览", icon: "canvas", action: () => this.stage.requestFullscreen() },
      ].filter(Boolean),
    };
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    globalThis.window?.removeEventListener("pagehide", this.onHide);
    clearInterval(this.timer);
    this.stopAccess?.();
    this.frame?.remove();
    release(this.id);
  }
}

export function sourceControls(controls, preview) {
  const moreItems = [...(controls?.moreItems || [])];
  if (controls?.toggleMode) moreItems.unshift({ label: controls.modeTitle, icon: "edit", action: controls.toggleMode });
  return {
    ...controls, mode: "edit", modeTitle: "预览 HTML", moreItems,
    toggleMode: controls?.state === "saving" ? undefined : preview,
  };
}
