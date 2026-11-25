const storageKey = "capsule-skill-sidebar-width";
const widthProperty = "--skill-sidebar-width";
const defaultWidth = 236;
const minimumWidth = 172;
const maximumWidth = 520;
const frameWidth = 320;
const clamp = (value, { min, max }) => Math.min(max, Math.max(min, value));

export function skillSidebarWidthRange(stageWidth) {
  const width = Math.max(0, Math.floor(stageWidth));
  const compactWidth = Math.min(minimumWidth, Math.floor(width * 0.4));
  const max = Math.min(maximumWidth, Math.max(compactWidth, width - frameWidth));
  return { min: Math.min(minimumWidth, max), max };
}

export class SkillSidebarResize {
  constructor({ stage, sidebar, handle }) {
    this.stage = stage;
    this.handle = handle;
    this.document = stage.ownerDocument ?? globalThis.document;
    this.host = this.document?.defaultView ?? globalThis.window;
    this.preferred = defaultWidth;
    try {
      const saved = Number(this.host?.localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved > 0) this.preferred = Math.round(saved);
    } catch { /* The divider also works without local storage. */ }

    handle.tabIndex = 0;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    if (!handle.getAttribute("aria-label")) handle.setAttribute("aria-label", "调整内部胶囊栏宽度");
    if (sidebar.id) handle.setAttribute("aria-controls", sidebar.id);

    this.onPointerDown = (event) => this.start(event);
    this.onPointerMove = (event) => this.move(event);
    this.onPointerUp = (event) => {
      if (event.pointerId !== this.drag?.pointerId) return;
      this.move(event);
      this.finish(true);
    };
    this.onCancel = (event) => {
      if (this.drag && (event.pointerId === undefined || event.pointerId === this.drag.pointerId)) this.finish(false);
    };
    this.onKeyDown = (event) => this.keydown(event);
    this.onResize = () => this.apply();
    handle.addEventListener("pointerdown", this.onPointerDown);
    handle.addEventListener("lostpointercapture", this.onCancel);
    handle.addEventListener("keydown", this.onKeyDown);
    this.host?.addEventListener("resize", this.onResize);
    const Observer = this.host?.ResizeObserver;
    if (Observer) {
      this.observer = new Observer(this.onResize);
      this.observer.observe(stage);
    }
    this.apply();
  }

  apply() {
    this.range = skillSidebarWidthRange(this.stage.clientWidth || defaultWidth + frameWidth);
    this.width = clamp(this.preferred, this.range);
    this.stage.style.setProperty(widthProperty, `${this.width}px`);
    this.handle.setAttribute("aria-valuemin", String(this.range.min));
    this.handle.setAttribute("aria-valuemax", String(this.range.max));
    this.handle.setAttribute("aria-valuenow", String(this.width));
    this.handle.setAttribute("aria-valuetext", `${this.width} 像素`);
  }

  change(width) {
    const fitted = clamp(Math.round(width), this.range);
    if (fitted === this.width) return false;
    this.preferred = fitted;
    this.apply();
    return true;
  }

  keydown(event) {
    if (event.key === "Escape" && this.drag) {
      event.preventDefault();
      event.stopPropagation();
      this.finish(false);
      return;
    }
    if (this.drag || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = (event.shiftKey ? 40 : 10) * (event.key === "ArrowLeft" ? -1 : 1);
    const width = event.key === "Home" ? this.range.min : event.key === "End" ? this.range.max : this.width + delta;
    if (this.change(width)) this.persist();
  }

  start(event) {
    if (event.button !== 0 || event.isPrimary === false || this.drag) return;
    event.preventDefault();
    this.apply();
    this.drag = { pointerId: event.pointerId, x: event.clientX, width: this.width, preferred: this.preferred };
    this.handle.focus({ preventScroll: true });
    this.stage.classList.add("skill-sidebar-resizing");
    this.document?.addEventListener("pointermove", this.onPointerMove);
    this.document?.addEventListener("pointerup", this.onPointerUp);
    this.document?.addEventListener("pointercancel", this.onCancel);
    this.host?.addEventListener("blur", this.onCancel);
    try { this.handle.setPointerCapture(event.pointerId); } catch { /* Document listeners remain active. */ }
  }

  move(event) {
    const drag = this.drag;
    if (event.pointerId === drag?.pointerId) this.change(drag.width + event.clientX - drag.x);
  }

  finish(commit) {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    this.stage.classList.remove("skill-sidebar-resizing");
    this.document?.removeEventListener("pointermove", this.onPointerMove);
    this.document?.removeEventListener("pointerup", this.onPointerUp);
    this.document?.removeEventListener("pointercancel", this.onCancel);
    this.host?.removeEventListener("blur", this.onCancel);
    try { this.handle.releasePointerCapture(drag.pointerId); } catch { /* Capture may already be gone. */ }
    if (!commit || this.width === drag.width) {
      this.preferred = drag.preferred;
      this.apply();
    } else this.persist();
  }

  persist() {
    try { this.host?.localStorage.setItem(storageKey, String(this.preferred)); } catch { /* Local storage is optional. */ }
  }

  destroy() {
    this.finish(false);
    this.observer?.disconnect();
    this.host?.removeEventListener("resize", this.onResize);
    this.handle.removeEventListener("pointerdown", this.onPointerDown);
    this.handle.removeEventListener("lostpointercapture", this.onCancel);
    this.handle.removeEventListener("keydown", this.onKeyDown);
    this.stage.style.removeProperty(widthProperty);
  }
}
