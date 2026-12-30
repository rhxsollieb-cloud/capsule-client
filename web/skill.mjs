import { action, readText } from "./api.mjs";
import { button, node, replace, shortCommit } from "./dom.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { canEdit } from "./permissions.mjs";
import { withEditLease } from "./edit-lease.mjs";
import { connectSkillCapsules } from "./skill-capsule-channel.mjs";
import { SkillCapsules } from "./skill-capsules.mjs";
import { taskBoard } from "./skill-location.mjs";

const states = { unregistered: "尚未注册到本机", registered: "已注册 · 未启动", starting: "正在启动", running: "协作页面运行中", stopping: "正在关闭", stopped: "协作页面已关闭", failed: "协作页面启动失败", unknown: "上次会话待核对" };

function availableUpdate(status) {
  if (!status?.updateAvailable || status.needsConversion || status.serverError || status.peer) return null;
  if (status.state === "running") return { label: status.latestHasUI === false ? "关闭并更新" : "更新并重载", operation: "skill-reload" };
  if (["registered", "stopped", "failed"].includes(status.state))
    return (status.latestHasUI ?? status.hasUI) ? { label: "更新并启动", operation: "skill-start" }
      : { label: "更新本机版本", operation: "skill-register" };
  return null;
}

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
    this.updateBar = node("div", "skill-update");
    this.updateText = node("span");
    this.updateText.setAttribute("role", "status");
    this.updateButton = button("", () => this.applyUpdate(), "button primary");
    this.updateBar.append(this.updateText, this.updateButton);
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
    if (!this.capsules && this.frameMethods?.includes("locate")) {
      this.pendingLocation = null;
      const channel = this.capsuleChannel;
      void channel.request("locate", { key }).then((result) => {
        if (result?.key !== key) throw new Error("未能确认目标位置，请重新复制路径");
      }).catch((error) => {
        if (this.active() && this.capsuleChannel === channel) this.onError(error);
      });
      return;
    }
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
    this.frameSessionId = null;
  }
  matchesFrame(status) {
    return status.state === "running" && this.frameUrl === status.session?.url && this.frameSessionId === status.session?.id;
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
      // A CLI or another tab can replace the process while this frame still holds drafts.
      if (this.hasDirty() && this.frameUrl && !this.matchesFrame(status)) {
        this.pendingStatus = status;
        this.notifyControls();
        return;
      }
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
  async applyUpdate() {
    if (!this.active() || this.busy) return;
    if (this.pendingStatus) {
      try {
        if (await this.prepareLeave("close") && this.active() && this.pendingStatus) this.render(this.pendingStatus);
      } catch (error) { if (this.active()) this.onError(error); }
      return;
    }
    const update = availableUpdate(this.status);
    if (update) return this.perform(update.operation);
  }
  showUpdate() {
    const status = this.status;
    if (!this.pendingStatus && (!status?.updateAvailable || status.needsConversion || status.serverError)) {
      this.updateBar.remove();
      return;
    }
    const update = this.pendingStatus ? { label: "载入当前版本" } : availableUpdate(status);
    const version = `本机 ${shortCommit(status.commit)} → 服务端 ${shortCommit(status.latestCommit)}`;
    const hint = status.peer ? `请在本机端口 ${status.session.ownerPort} 的工作台更新。`
      : status.latestHasUI === false && status.state === "running" ? "新版仅提供 CLI，更新会关闭当前页面。"
      : status.state === "running" ? "更新会重启协作页面，请先保存修改。" : "";
    const text = this.pendingStatus ? "协作会话已在别处更换或关闭。已保留当前页面，请先备份未保存的修改。"
      : `Skill 有新版本 · ${version}  ${hint}`.trim();
    if (this.updateText.textContent !== text) this.updateText.textContent = text;
    this.updateButton.classList.toggle("hidden", !update);
    this.updateButton.disabled = Boolean(this.busy);
    this.updateButton.textContent = this.busy && this.operation === update?.operation ? "更新中…" : update?.label || "";
    if (!this.updateBar.parentNode) this.wrapper.insertBefore(this.updateBar, this.wrapper.firstChild);
  }
  render(status) {
    this.pendingStatus = null;
    if (!status.peer) this.foldPeer = false;
    this.status = status;
    const text = status.needsConversion ? "此代码尚未整理为 Skill。转换会保留原代码，并建立 SKILL.md 和独立 CLI。"
      : this.operationError || status.serverError || status.session?.error ||
      (status.state === "unknown" ? "无法确认上次本机会话，请在原工作台关闭页面后，通过标题菜单重新启动。" : status.lastSession?.error)
      || "";
    this.message(text, Boolean(this.operationError || status.serverError || status.session?.error));
    const url = status.state === "running" && !this.foldPeer ? status.session?.url : null;
    if (url && !this.matchesFrame(status)) {
      this.releaseFrame();
      const frame = node("iframe", "skill-frame");
      if (this.cap.name === taskBoard) frame.allow = "clipboard-write 'src'";
      this.disconnectFrameTheme = connectFrameTheme(frame, new URL(url).origin);
      frame.src = url;
      frame.title = `${this.cap.name} · 本机协作页面`;
      frame.referrerPolicy = "no-referrer";
      this.frameUrl = url;
      this.frameSessionId = status.session.id;
      const current = () => this.active() && this.capsuleChannel === channel;
      const channel = connectSkillCapsules(frame, {
        onDeclare: (declared, { methods, views } = {}) => {
          if (!current()) return;
          this.frameMethods = declared ? methods : null;
          if (!declared) { this.hideCapsules(); this.setFrameDirty(false); }
          else if (methods?.includes("locate") && !methods.includes("ls") && !methods.includes("list")) {
            if (this.pendingLocation) this.locate(this.pendingLocation);
          }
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
  notifyControls() {
    if (!this.active()) return;
    this.showUpdate();
    this.onControlsChanged?.();
  }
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
    if (this.pendingStatus) return { state: "dirty", statusText: "协作会话已变化", detail: this.updateText.textContent };
    const status = this.status;
    const running = ["running", "starting", "stopping"].includes(status?.state);
    const busy = Boolean(this.busy);
    const current = (callback, allowBusy = false) => () => { if (this.active() && (allowBusy || !this.busy)) return callback(); };
    let state = "clean", statusText = "";
    if (busy) {
      state = "loading";
      statusText = { "skill-reload": "更新中", "skill-register": "注册中", "skill-start": "启动中", "skill-stop": "关闭中", "convert-skill": "转换中" }[this.operation] || "处理中";
    } else if (this.messageError || status?.state === "failed") { state = "error"; statusText = status?.state === "failed" ? "启动失败" : "本机异常"; }
    else if (!status || ["starting", "stopping"].includes(status.state)) { state = "loading"; statusText = status ? states[status.state] : "读取本机状态"; }
    else if (this.hasDirty()) { state = "dirty"; statusText = "有未保存的修改"; }
    else if (status.needsConversion || status.updateAvailable || status.state === "unknown") {
      state = "warning";
      statusText = status.needsConversion ? "待转换" : status.updateAvailable ? "有新版本" : "会话待核对";
    }
    const update = availableUpdate(status);
    const moreItems = [
      update && { label: update.label, icon: "refresh", disabled: busy, action: current(() => this.applyUpdate()) },
      !update && status && (status.latestHasUI ?? status.hasUI) && !running && status.state !== "unknown" && !status.needsConversion && { label: "启动协作页面", icon: "play", disabled: busy, action: current(() => this.perform("skill-start")) },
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
    if (this.busy || this.pendingStatus || !this.active()) return;
    if (operation === "convert-skill" && !canEdit(this.cap)) { this.message("当前身份没有该 cap 的修改权限", true); return; }
    const reload = operation === "skill-reload";
    const status = this.status;
    if (reload && availableUpdate(status)?.operation !== operation) return;
    if (operation === "skill-stop" || reload) {
      try { if (!await this.prepareLeave("close") || this.busy || this.pendingStatus || !this.active()) return; }
      catch (error) { if (this.active()) this.onError(error); return; }
      if (reload && (status.session.id !== this.status.session?.id || status.latestCommit !== this.status.latestCommit ||
          availableUpdate(this.status)?.operation !== operation)) return;
    }
    this.request++;
    this.refreshing = false;
    this.refreshRequest = null;
    this.busy = true;
    this.operation = operation;
    this.operationError = null;
    if (reload) this.stage.inert = true;
    this.notifyControls();
    try {
      const fields = { name: this.cap.name, ...(operation === "convert-skill" ? { token: this.cap.token } : {}) };
      if (reload) Object.assign(fields, { sessionId: status.session.id, latestCommit: status.latestCommit });
      const result = operation === "convert-skill" ? await withEditLease(this.cap.name, "content", (lease) => action(operation, fields, { lease })) : await action(operation, fields);
      if (operation === "convert-skill") this.onSaved(result);
      else if (this.active()) this.render(result);
    } catch (error) { if (this.active()) { this.operationError = error.message; this.message(error.message, true); this.onError(error); } }
    finally {
      if (reload) this.stage.inert = false;
      this.busy = false;
      this.operation = null;
      if (this.active()) { this.notifyControls(); this.refresh(); }
    }
  }
}
