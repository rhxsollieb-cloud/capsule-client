import { action, readText } from "./api.mjs";
import { node, replace, shortCommit } from "./dom.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { canEdit } from "./permissions.mjs";
import { withEditLease } from "./edit-lease.mjs";
import { connectSkillCapsules } from "./skill-capsule-channel.mjs";
import { SkillCapsules } from "./skill-capsules.mjs";

const states = { unregistered: "尚未注册到本机", registered: "已注册 · 未启动", starting: "正在启动", running: "协作页面运行中", stopping: "正在关闭", stopped: "协作页面已关闭", failed: "协作页面启动失败", unknown: "上次会话待核对" };

function connectFrameTheme(frame, origin) {
  const root = document.documentElement;
  const send = () => {
    const theme = root.dataset.theme === "dark" ? "dark" : "light";
    frame.contentWindow?.postMessage({ type: "capsule:theme", theme }, origin);
  };
  const observer = new MutationObserver(send);
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  frame.addEventListener("load", send);
  return () => {
    observer.disconnect();
    frame.removeEventListener("load", send);
  };
}

export class SkillView {
  constructor(container, cap, { isCurrent, onError, onRun, onOpenEntry, onSaved, onControlsChanged, onSidebarChanged, onCopyPath, onInspect }) {
    Object.assign(this, { cap, isCurrent, onError, onRun, onOpenEntry, onSaved, onControlsChanged, onSidebarChanged, onCopyPath, onInspect });
    this.request = 0;
    this.wrapper = node("div", "skill-view");
    this.notice = node("p", "skill-notice hidden");
    this.stage = node("div", "skill-stage");
    this.wrapper.append(this.notice, this.stage);
    replace(container, this.wrapper);
    this.refresh(cap);
  }
  active() { return !this.disposed && this.isCurrent(); }
  hasDirty() { return this.active() && Boolean(this.frameDirty); }
  setFrameDirty(dirty) {
    if (Boolean(this.frameDirty) === dirty) return;
    this.frameDirty = dirty;
    this.notifyControls();
  }
  async prepareLeave(reason) {
    if (!this.active() || !this.frameUrl) return true;
    if (!this.frameMethods?.includes("prepare-leave")) {
      if (this.hasDirty()) throw new Error("请先在 Skill 中保存当前修改");
      return true;
    }
    const channel = this.capsuleChannel;
    if (this.leaveRequest?.channel === channel && this.leaveRequest.reason === reason) return this.leaveRequest.result;
    const result = channel.request("prepare-leave", { reason }).then((reply) => {
      if (!this.active() || this.capsuleChannel !== channel) return false;
      if (typeof reply?.allowed !== "boolean") throw new Error("Skill 未确认能否离开当前页面");
      return reply.allowed;
    });
    const request = { channel, reason, result };
    this.leaveRequest = request;
    try { return await result; }
    finally { if (this.leaveRequest === request) this.leaveRequest = null; }
  }
  locate(key) {
    clearTimeout(this.locationTimer);
    if (!this.capsules) {
      this.pendingLocation = key;
      this.locationTimer = setTimeout(() => {
        this.pendingLocation = null;
        if (this.active()) this.onError(new Error("内部页面未就绪，请检查启动状态后重新定位"));
      }, 30000);
      return;
    }
    this.pendingLocation = null;
    void this.capsules.locate(key).catch(this.onError);
  }
  destroy() { clearTimeout(this.locationTimer); this.disposed = true; this.request++; this.releaseFrame(); }
  hideCapsules() {
    if (!this.capsules) return;
    this.onSidebarChanged?.(null);
    this.wrapper.insertBefore(this.notice, this.stage);
    this.capsules.destroy();
    this.capsules = null;
  }
  releaseFrame() {
    this.frameMethods = null;
    this.setFrameDirty(false);
    this.hideCapsules();
    this.capsuleChannel?.close();
    this.capsuleChannel = null;
    this.disconnectFrameTheme?.();
    this.disconnectFrameTheme = null;
    this.frameUrl = null;
  }
  async refresh(cap = this.cap) {
    this.cap = cap;
    if (!this.active() || this.busy || this.refreshing) return;
    const request = ++this.request;
    this.refreshRequest = request;
    this.refreshing = true;
    try {
      const status = await action("skill-status", { name: cap.name });
      if (!this.active() || request !== this.request) return;
      const first = !this.opened;
      this.opened = true;
      if (first && !status.needsConversion && !status.serverError &&
          ["unregistered", "registered", "stopped"].includes(status.state) && (status.latestHasUI ?? status.hasUI)) {
        this.status = status;
        await this.perform("skill-start");
      } else this.render(status);
    } catch (error) { if (this.active() && request === this.request) this.message(error.message, true); }
    finally { if (this.refreshRequest === request) { this.refreshing = false; this.refreshRequest = null; } }
  }
  message(text, error = false) {
    this.messageText = text;
    this.messageError = error;
    this.notice.textContent = text;
    this.notice.className = `skill-notice${error ? " error-message" : ""}${text ? "" : " hidden"}`;
    this.notifyControls();
  }
  render(status) {
    this.status = status;
    const text = status.needsConversion ? "此代码尚未整理为 Skill。转换会保留原代码，并建立 SKILL.md 和独立 CLI。"
      : status.updateAvailable ? "服务端已有新提交；当前页面继续使用已注册版本，关闭后再注册新版本。"
      : this.operationError || status.serverError || status.session?.error ||
      (status.state === "unknown" ? "无法确认上次本机会话，请在原工作台关闭页面后，通过标题菜单重新启动。" : status.lastSession?.error)
      || "";
    this.message(text, Boolean(this.operationError || status.serverError || status.session?.error));
    const url = status.state === "running" && !this.foldPeer ? status.session?.url : null;
    if (url && this.frameUrl !== url) {
      this.releaseFrame();
      const frame = node("iframe", "skill-frame");
      this.disconnectFrameTheme = connectFrameTheme(frame, new URL(url).origin);
      frame.src = url;
      frame.title = `${this.cap.name} · 本机协作页面`;
      frame.referrerPolicy = "no-referrer";
      this.frameUrl = url;
      const current = () => this.active() && this.capsuleChannel === channel;
      const channel = connectSkillCapsules(frame, {
        onDeclare: (declared, { methods, views } = {}) => {
          if (!current()) return;
          this.frameMethods = declared ? methods : null;
          if (!declared) { this.hideCapsules(); this.setFrameDirty(false); }
          else if (!this.capsules) {
            this.capsules = new SkillCapsules(this.stage, frame, channel, { onError: this.onError, onCopyPath: this.onCopyPath,
              skillName: this.cap.name, onInspect: this.onInspect, methods, views, notice: this.notice });
            this.onSidebarChanged?.(this.capsules.element, this.capsules.toolbar);
            if (this.pendingLocation) this.locate(this.pendingLocation);
          }
        },
        onState: ({ dirty, active }) => {
          if (!current()) return;
          this.setFrameDirty(dirty);
          if (active !== undefined) this.capsules?.setActive(active);
        },
        onRefresh: () => { if (current()) this.capsules?.refresh(); },
        onDrop: (ticket, target) => { if (current()) return this.capsules?.dropFromFrame(ticket, target); },
      });
      channel.channels = status.session.channels;
      this.capsuleChannel = channel;
      replace(this.stage, frame);
    } else if (!url) {
      if (this.frameUrl) { this.releaseFrame(); replace(this.stage); }
      this.loadManual();
    }
  }
  notifyControls() { if (this.active()) this.onControlsChanged?.(); }
  canRegister(status) {
    return status && ["unregistered", "registered", "stopped", "failed"].includes(status.state)
      && !status.needsConversion && !status.serverError && (!status.registered || status.updateAvailable);
  }
  async togglePeer() {
    const fold = !this.foldPeer;
    if (fold && !await this.prepareLeave("close")) return;
    if (!this.active() || !this.status?.peer || fold === this.foldPeer) return;
    this.foldPeer = fold;
    this.render(this.status);
  }
  controlsInfo() {
    if (!this.active()) return null;
    const status = this.status;
    const running = ["running", "starting", "stopping"].includes(status?.state);
    const busy = Boolean(this.busy);
    const current = (callback, allowBusy = false) => () => { if (this.active() && (allowBusy || !this.busy)) return callback(); };
    let state = "clean", statusText = "";
    if (busy) {
      state = "loading";
      statusText = { "skill-register": "注册中", "skill-start": "启动中", "skill-stop": "关闭中", "convert-skill": "转换中" }[this.operation] || "处理中";
    } else if (this.messageError || status?.state === "failed") { state = "error"; statusText = status?.state === "failed" ? "启动失败" : "本机异常"; }
    else if (!status || ["starting", "stopping"].includes(status.state)) { state = "loading"; statusText = status ? states[status.state] : "读取本机状态"; }
    else if (this.hasDirty()) { state = "dirty"; statusText = "有未保存的修改"; }
    else if (status.needsConversion || status.updateAvailable || status.state === "unknown") {
      state = "warning";
      statusText = status.needsConversion ? "待转换" : status.updateAvailable ? "有新版本" : "会话待核对";
    }
    const moreItems = [
      status && (status.latestHasUI ?? status.hasUI) && !running && status.state !== "unknown" && !status.needsConversion && { label: "启动协作页面", icon: "play", disabled: busy, action: current(() => this.perform("skill-start")) },
      status?.peer && { label: this.foldPeer ? "显示协作页面" : "收起协作页面", icon: this.foldPeer ? "play" : "close", action: current(() => this.togglePeer()) },
      !status?.peer && (running || status?.state === "unknown") && { label: status.state === "unknown" ? "核对旧会话" : "关闭协作页面", icon: "close", disabled: busy, action: current(() => this.perform("skill-stop")) },
      { label: "运行 Skill CLI", icon: "terminal", disabled: busy, action: current(() => this.onRun(this.cap)) },
      { label: "查看 SKILL.md", icon: "text", action: current(() => this.onOpenEntry("SKILL.md"), true) },
      status?.needsConversion && { label: "转换为 Skill", icon: "code", disabled: busy || !canEdit(this.cap), action: current(() => this.perform("convert-skill")) },
      status?.cli && {
        label: "CLI 与本机状态", icon: "info",
        information: { title: "独立 CLI 与本机状态", values: [
          `CLI：${status.cli.command} ${status.cli.entry}`, `工作目录：${status.cli.cwd}`, `CAPSULE_SKILL_STATE=${status.cli.state}`,
          `通过客户端 run ${this.cap.name} -- 参数执行。Agent 可在同一状态目录下调用独立 CLI。`,
        ] },
      },
    ].filter(Boolean);
    const detail = [
      status?.peer ? `协作页面由本机 ${status.session.ownerPort} 工作台管理` : states[status?.state] || "读取本机状态…", status?.commit && `已注册提交：${shortCommit(status.commit)}`,
      status?.registered && !status.hasUI && "此 Skill 仅使用独立 CLI。", this.messageText,
    ].filter(Boolean).join("\n");
    let registration;
    if (this.canRegister(status)) registration = { label: status.updateAvailable ? "注册新版本" : "注册到本机", disabled: busy,
      action: current(() => { if (this.canRegister(this.status)) return this.perform("skill-register"); }) };
    else if (status?.registered) registration = { label: "本机注册", disabled: busy, information: { title: "本机注册", values: [
      states[status.state], status.commit && `已注册提交：${status.commit}`,
      status.updateAvailable && status.latestCommit && `可用提交：${status.latestCommit}`,
    ].filter(Boolean) } };
    return { state, statusText, detail, moreItems, registration };
  }
  async loadManual() {
    if (this.manualCommit === this.cap.commit && this.manualSurface) {
      if (!this.stage.contains(this.manualSurface)) replace(this.stage, this.manualSurface);
      return;
    }
    if (this.readingManual) return;
    this.readingManual = true;
    const cap = this.cap;
    try {
      const record = await readText(cap.name, "SKILL.md", () => this.active() && this.cap.commit === cap.commit);
      if (!record || this.frameUrl || !this.active()) return;
      const body = record.body.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
      this.manualSurface = node("div", "reading-surface");
      this.manualSurface.append(renderMarkdown(body, { name: cap.name, entry: "SKILL.md", onOpenEntry: this.onOpenEntry }));
      this.manualCommit = cap.commit;
      replace(this.stage, this.manualSurface);
    } catch (error) { if (this.active() && !this.status?.needsConversion) this.message(error.message, true); }
    finally { this.readingManual = false; }
  }
  async perform(operation) {
    if (this.busy || !this.active()) return;
    if (operation === "convert-skill" && !canEdit(this.cap)) { this.message("当前身份没有该 cap 的修改权限", true); return; }
    if (operation === "skill-stop") {
      try { if (!await this.prepareLeave("close") || this.busy || !this.active()) return; }
      catch (error) { if (this.active()) this.onError(error); return; }
    }
    this.request++;
    this.refreshing = false;
    this.refreshRequest = null;
    this.busy = true;
    this.operation = operation;
    this.operationError = null;
    this.notifyControls();
    try {
      const fields = { name: this.cap.name, ...(operation === "convert-skill" ? { token: this.cap.token } : {}) };
      const result = operation === "convert-skill" ? await withEditLease(this.cap.name, "content", (lease) => action(operation, fields, { lease })) : await action(operation, fields);
      if (operation === "convert-skill") this.onSaved(result);
      else if (this.active()) this.render(result);
    } catch (error) { if (this.active()) { this.operationError = error.message; this.message(error.message, true); this.onError(error); } }
    finally { this.busy = false; this.operation = null; if (this.active()) { this.notifyControls(); this.refresh(); } }
  }
}
