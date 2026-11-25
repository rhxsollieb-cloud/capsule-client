import assert from "node:assert/strict";
import test from "node:test";
import { SkillSidebarResize, skillSidebarWidthRange } from "../web/skill-sidebar-resize.mjs";

const preferenceKey = "capsule-skill-sidebar-width";
const property = "--skill-sidebar-width";

function send(target, type, values) {
  const event = Object.assign(new Event(type, { cancelable: true }), values);
  target.dispatchEvent(event);
  return event;
}

function fixture({ viewport = 900, savedWidth } = {}) {
  const storage = new Map([["capsule-navigation-widths", '{"library":225,"native":200}']]);
  if (savedWidth !== undefined) storage.set(preferenceKey, String(savedWidth));
  const styles = new Map(), classes = new Set(), attributes = new Map();
  const host = new EventTarget(), owner = new EventTarget(), handle = new EventTarget();
  let observer, disconnected = false;
  host.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  host.ResizeObserver = class {
    constructor(callback) { observer = callback; }
    observe() {}
    disconnect() { disconnected = true; }
  };
  owner.defaultView = host;
  const stage = { clientWidth: viewport, ownerDocument: owner, style: {
    setProperty: (key, value) => styles.set(key, value), removeProperty: (key) => styles.delete(key),
  }, classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) } };
  Object.assign(handle, {
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    focus() {},
    setPointerCapture(id) { this.pointerId = id; },
    releasePointerCapture(id) { delete this.pointerId; send(this, "lostpointercapture", { pointerId: id }); },
  });
  const divider = new SkillSidebarResize({ stage, sidebar: { id: "local-capsules" }, handle });
  const resize = (width) => { stage.clientWidth = width; if (!disconnected) observer(); };
  return { divider, owner, handle, host, resize, styles, classes, attributes, storage, disconnected: () => disconnected };
}

test("默认宽度独立，键盘调整设置并保存分隔线范围", () => {
  const { divider, handle, styles, attributes, storage } = fixture();
  assert.equal(styles.get(property), "236px");
  assert.equal(handle.tabIndex, 0);
  assert.equal(attributes.get("role"), "separator");
  assert.equal(attributes.get("aria-orientation"), "vertical");
  assert.equal(attributes.get("aria-controls"), "local-capsules");
  assert.equal(attributes.get("aria-valuemin"), "172");
  assert.equal(attributes.get("aria-valuemax"), "520");

  assert.equal(send(handle, "keydown", { key: "ArrowRight" }).defaultPrevented, true);
  assert.equal(styles.get(property), "246px");
  send(handle, "keydown", { key: "ArrowLeft", shiftKey: true });
  assert.equal(styles.get(property), "206px");
  send(handle, "keydown", { key: "Home" });
  assert.equal(styles.get(property), "172px");
  send(handle, "keydown", { key: "End" });
  assert.equal(styles.get(property), "520px");
  assert.equal(attributes.get("aria-valuenow"), "520");
  assert.equal(storage.get(preferenceKey), "520");
  assert.equal(storage.get("capsule-navigation-widths"), '{"library":225,"native":200}');
  divider.destroy();
});

test("阶段收窄保留 iframe 空间，恢复宽度时继续使用独立偏好", () => {
  const { divider, styles, storage, resize } = fixture({ savedWidth: 370 });
  assert.equal(styles.get(property), "370px");
  resize(520);
  assert.equal(styles.get(property), "200px");
  resize(360);
  assert.equal(styles.get(property), "144px");
  assert.deepEqual(skillSidebarWidthRange(360), { min: 144, max: 144 });
  resize(900);
  assert.equal(styles.get(property), "370px");
  assert.equal(storage.get(preferenceKey), "370");
  divider.destroy();
});

test("仅捕获的指针可变更宽度，取消或卸载恢复原值并解除遮罩", () => {
  const { divider, owner, handle, host, resize, styles, classes, storage, disconnected } = fixture();
  const begin = () => send(handle, "pointerdown", { button: 0, isPrimary: true, pointerId: 2, clientX: 310 });
  begin();
  assert.equal(handle.pointerId, 2);
  assert.equal(classes.has("skill-sidebar-resizing"), true);
  send(owner, "pointermove", { pointerId: 9, clientX: 500 });
  assert.equal(styles.get(property), "236px");
  send(owner, "pointermove", { pointerId: 2, clientX: 350 });
  assert.equal(styles.get(property), "276px");
  send(owner, "pointercancel", { pointerId: 2 });
  assert.equal(classes.has("skill-sidebar-resizing"), false);
  assert.equal(styles.get(property), "236px");
  assert.equal(storage.has(preferenceKey), false);

  begin();
  send(owner, "pointerup", { pointerId: 2, clientX: 390 });
  assert.equal(styles.get(property), "316px");
  assert.equal(storage.get(preferenceKey), "316");
  begin();
  send(owner, "pointermove", { pointerId: 2, clientX: 370 });
  divider.destroy();
  assert.equal(classes.has("skill-sidebar-resizing"), false);
  assert.equal(handle.pointerId, undefined);
  assert.equal(disconnected(), true);
  host.dispatchEvent(new Event("resize"));
  resize(550);
  send(handle, "keydown", { key: "Home" });
  assert.equal(styles.has(property), false);
  assert.equal(storage.get(preferenceKey), "316");
});
