import test from "node:test";
import assert from "node:assert/strict";
import { transfers } from "../web/capsule-transfer.mjs";
import { DocumentHeader } from "../web/document-header.mjs";
import { icon } from "../web/icons.mjs";
import { SkillView } from "../web/skill.mjs";
import { KnowledgeTree } from "../web/tree.mjs";
import { Workspace } from "../web/workspace.mjs";

const cap = (name = "工具", commit = "commit-1") => ({ name, commit, kind: "code", token: `${commit}-token` });
const registered = { state: "registered", registered: true, hasUI: true, commit: "commit-1" };
const running = { ...registered, state: "running", session: { url: "http://127.0.0.1:12345/" } };
const settled = () => new Promise((resolve) => setImmediate(resolve));
const command = (view, label) => view.controlsInfo().moreItems.find((item) => item.label === label);

function fixture(t, respond) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const themeRoot = { dataset: { theme: "light" } }, themeListeners = new Set();
  const hostListeners = new Set();
  const host = {
    innerWidth: 1200, innerHeight: 900,
    addEventListener(type, listener) { if (type === "message") hostListeners.add(listener); },
    removeEventListener(type, listener) { if (type === "message") hostListeners.delete(listener); },
  };
  const element = (tag) => {
    const value = {
      tag, children: [], listeners: {}, attributes: {}, dataset: {}, style: { setProperty() {}, removeProperty() {} }, className: "", value: "",
      clientWidth: 1000,
      get parentNode() { return this.parent; },
      get firstChild() { return this.children[0] ?? null; },
      append(...children) { for (const child of children) this.insertBefore(child, null); },
      insertBefore(child, next) {
        child.remove();
        child.parent = this;
        this.children.splice(next === null ? this.children.length : this.children.indexOf(next), 0, child);
      },
      before(child) { this.parent.insertBefore(child, this); },
      remove() {
        if (!this.parent) return;
        const index = this.parent.children.indexOf(this);
        if (index !== -1) this.parent.children.splice(index, 1);
        this.parent = null;
      },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      querySelectorAll(selector) {
        const matches = {
          ".tree-row": (child) => child.classList.contains("tree-row"),
          ".tree-row.selected": (child) => child.classList.contains("tree-row") && child.classList.contains("selected"),
          ".tree-row button": (child) => child.tag === "button" && child.closest(".tree-row"),
        }[selector];
        if (!matches) return [];
        const descendants = (parent) => parent.children.flatMap((child) => [child, ...descendants(child)]);
        return descendants(this).filter(matches);
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0]; },
      closest(selector) { return this.classList.contains(selector.slice(1)) ? this : this.parent?.closest(selector); },
      focus() { document.activeElement = this; },
      getBoundingClientRect() { return { width: 50, height: 20, top: 10, left: 10, bottom: 30 }; },
      contains(target) { return target === this || this.children.some((child) => child.contains(target)); },
      setAttribute(name, content) { this.attributes[name] = content; },
      getAttribute(name) { return this.attributes[name] ?? null; },
      addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
      removeEventListener(type, listener) { this.listeners[type] = this.listeners[type]?.filter((handler) => handler !== listener) || []; },
      click() { return Promise.all((this.listeners.click || []).map((listener) => listener({ preventDefault() {}, stopPropagation() {} }))); },
    };
    if (tag === "iframe") {
      value.messages = [];
      value.ownerDocument = { defaultView: host };
      value.contentWindow = { postMessage: (message, origin) => value.messages.push({ message, origin }) };
    }
    value.classList = {
      contains: (name) => value.className.split(/\s+/).includes(name),
      add: (name) => value.classList.toggle(name, true),
      remove: (name) => value.classList.toggle(name, false),
      toggle(name, include) {
        const names = new Set(value.className.split(/\s+/).filter(Boolean));
        if (include ?? !names.has(name)) names.add(name); else names.delete(name);
        value.className = [...names].join(" ");
      },
    };
    return value;
  };
  const MutationObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(target, { attributeFilter }) {
      assert.equal(target, themeRoot);
      assert.deepEqual(attributeFilter, ["data-theme"]);
      themeListeners.add(this.callback);
    }
    disconnect() { themeListeners.delete(this.callback); }
  };
  const document = { createElement: element, createElementNS: (_namespace, tag) => element(tag), documentElement: themeRoot, body: element("body"),
    addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, "document", { value: document, configurable: true, writable: true });
  Object.defineProperty(globalThis, "MutationObserver", { value: MutationObserver, configurable: true });
  Object.defineProperty(globalThis, "window", { value: host, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous); else delete globalThis.document;
    if (previousObserver) Object.defineProperty(globalThis, "MutationObserver", previousObserver); else delete globalThis.MutationObserver;
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else delete globalThis.window;
  });
  t.mock.method(SkillView.prototype, "loadManual", async () => {});
  const calls = [], errors = [], ran = [], opened = [];
  t.mock.method(globalThis, "fetch", (_url, options) => {
    const input = JSON.parse(options.body);
    calls.push(input);
    return Promise.resolve(respond(input)).then((value) => value instanceof Response ? value : Response.json(value));
  });
  const container = element("div");
  const options = { isCurrent: () => true, onError: (error) => errors.push(error), onRun: (value) => ran.push(value), onOpenEntry: (entry) => opened.push(entry), onSaved() {} };
  const setTheme = (theme) => {
    themeRoot.dataset.theme = theme;
    for (const listener of themeListeners) listener();
  };
  const receive = (frame, message, origin = new URL(frame.src).origin) => {
    for (const listener of hostListeners) listener({ source: frame.contentWindow, data: { ...message, type: `capsule:internal:${message.type}` }, origin });
  };
  return { container, element, options, calls, errors, ran, opened, setTheme, receive };
}

test("选中含前端的Skill自动启动，手动关闭后当前视图保持关闭，状态轮询保留活跃iframe与CLI入口", async (t) => {
  let status = registered;
  const { container, options, calls, ran, opened, setTheme } = fixture(t, (input) => {
    if (input.action === "skill-start") status = running;
    if (input.action === "skill-stop") status = { ...registered, state: "stopped" };
    return status;
  });
  const view = new SkillView(container, cap(), options);
  await settled();
  assert.deepEqual(calls.map((input) => input.action), ["skill-status","skill-start","skill-status"]);
  assert.ok(command(view, "关闭协作页面"));
  assert.deepEqual(view.wrapper.children, [view.notice, view.stage]);
  assert.equal(view.notice.classList.contains("hidden"), true);
  assert.equal(view.controlsInfo().state, "clean");
  await command(view, "运行 Skill CLI").action();
  await command(view, "查看 SKILL.md").action();
  assert.deepEqual(ran, [view.cap]);
  assert.deepEqual(opened, ["SKILL.md"]);
  await settled();
  const frame = view.stage.children[0];
  assert.equal(frame.tag, "iframe");
  assert.equal(frame.src, running.session.url);
  for (const onLoad of frame.listeners.load) onLoad();
  setTheme("dark");
  assert.deepEqual(frame.messages.filter(({ message }) => message.type === "capsule:theme"), ["light", "dark"].map((theme) => ({
    message: { type: "capsule:theme", theme }, origin: "http://127.0.0.1:12345",
  })));
  await view.refresh(cap("工具", "new-server-commit"));
  assert.equal(view.stage.children[0], frame);
  assert.equal(view.controlsInfo().state, "clean");
  assert.equal(calls.filter((input) => input.action === "skill-start").length, 1);
  await command(view, "关闭协作页面").action();
  await settled();
  assert.equal(view.stage.children.includes(frame), false);
  setTheme("light");
  assert.equal(frame.messages.filter(({ message }) => message.type === "capsule:theme").length, 2);
  assert.equal(frame.listeners.load.length, 0);
  assert.equal(calls.filter((input) => input.action === "skill-stop").length, 1);
  view.destroy();
  await view.refresh();
  assert.equal(calls.filter((input) => input.action === "skill-stop").length, 1);
});

test("只有当前 iframe 声明后才显示内部胶囊栏，复用选中项、分页和创建上下文", async (t) => {
  const { container, options, errors, receive } = fixture(t, () => running);
  const sidebarChanges = [];
  options.onSidebarChanged = (sidebar) => sidebarChanges.push(sidebar);
  const view = new SkillView(container, cap(), options);
  await settled();
  const frame = view.stage.children[0];
  t.after(() => view.destroy());
  for (const onLoad of frame.listeners.load) onLoad();
  receive(frame, { type: "declare", version: 1 }, "http://127.0.0.1:9");
  assert.deepEqual(view.stage.children, [frame]);
  assert.deepEqual(sidebarChanges, []);
  receive(frame, { type: "declare", version: 1, methods: ["ls", "list", "open", "create", "action"],
    views: [{ kind: "custom", label: "自定义分类", icon: "layers" }] });
  const sidebar = view.capsules;
  const [, handle] = view.stage.children;
  assert.deepEqual(view.stage.children, [sidebar.element, handle, frame]);
  assert.equal(handle.getAttribute("aria-label"), "调整内部胶囊宽度");
  assert.deepEqual(sidebarChanges, [sidebar.element]);
  assert.equal(view.notice.parentNode, sidebar.element);
  assert.ok(view.stage.classList.contains("has-skill-capsules"));
  const lastRequest = () => frame.messages.filter(({ message }) => message.type === "capsule:internal:request").at(-1).message;
  const reply = (result) => receive(frame, { type: "response", id: lastRequest().id, result });
  assert.deepEqual(lastRequest().params, { path: "/", limit: 50, offset: 0 });
  const item = { name: "内部原件", path: "/项目/内部原件", kind: "custom", id: "resource", icon: "image-sparkles", exportable: true,
    actions: [{ id: "rename-original", label: "自定义操作" }] };
  reply({ items: [item], total: 2, nextOffset: 50 });
  await settled();
  const rowGlyph = (node) => node.children[0].children[1].children[0];
  const iconPath = (glyph) => glyph.children[0].getAttribute("d");
  const glyph = rowGlyph(sidebar.tree.element.children[0].children[0]);
  assert.equal(glyph.getAttribute("class"), "node-icon kind-custom");
  assert.equal(glyph.getAttribute("data-icon-preset"), "image-sparkles");
  assert.equal(iconPath(glyph), iconPath(icon("image-sparkles")));
  await sidebar.toolbar.children[0].click();
  const viewOption = sidebar.menu.element.children.find((entry) => entry.children[1]?.textContent === "自定义分类");
  assert.equal(iconPath(viewOption.children[0]), iconPath(icon("layers")));
  assert.notEqual(iconPath(viewOption.children[0]), iconPath(glyph));
  sidebar.menu.close({ restoreFocus: false });
  const more = sidebar.tree.more();
  assert.equal(lastRequest().params.offset, 50);
  reply({ items: [{ ...item, id: "other-resource", name: "另一个胶囊", path: "/项目/另一个胶囊", icon: "constructor" }], total: 2, nextOffset: null });
  await more;
  const fallback = rowGlyph(sidebar.tree.element.children[0].children[1]);
  assert.equal(fallback.getAttribute("data-icon-preset"), "layers");
  assert.equal(iconPath(fallback), iconPath(icon("layers")));
  const kindGlyph = rowGlyph(sidebar.tree.row({ ...item, kind: "image", icon: "<svg/>" }, 0));
  assert.equal(kindGlyph.getAttribute("data-icon-preset"), null);
  assert.equal(iconPath(kindGlyph), iconPath(icon("image")));
  const directoryGlyph = rowGlyph(sidebar.tree.row({ ...item, kind: "folder", icon: "directory" }, 0));
  assert.equal(directoryGlyph.getAttribute("data-icon-preset"), "directory");
  assert.notEqual(iconPath(directoryGlyph), iconPath(icon("file")));
  const outerTree = new KnowledgeTree(globalThis.document.createElement("div"), {});
  const outerGlyph = rowGlyph(outerTree.row({ ...item, kind: "image" }, 0));
  assert.equal(outerGlyph.getAttribute("data-icon-preset"), null);
  assert.equal(iconPath(outerGlyph), iconPath(icon("image")));
  outerTree.destroy();
  const opening = sidebar.tree.choose(item);
  assert.equal(lastRequest().method, "open");
  assert.deepEqual(lastRequest().params, item);
  assert.equal(sidebar.tree.selected, null);
  reply({});
  await opening;
  const create = sidebar.element.children[0].children.at(-1);
  await create.click();
  assert.equal(lastRequest().method, "create");
  assert.deepEqual(lastRequest().params, { target: { path: item.path } });
  reply({});
  await settled();
  const row = sidebar.tree.element.children[0].children[0].children[0];
  assert.equal(row.children[1].draggable, undefined);
  assert.equal(row.listeners.dragover, undefined);
  const moreOptions = row.children.at(-1);
  assert.equal(moreOptions.attributes["aria-label"], `${item.name} · 节点操作`);
  await moreOptions.click();
  await sidebar.tree.actions.menu.element.children[0].click();
  assert.equal(lastRequest().method, "action");
  assert.deepEqual(lastRequest().params, { item, actionId: "rename-original" });
  reply({});
  const filtering = sidebar.tree.setFilter("原件");
  assert.equal(lastRequest().method, "list");
  assert.equal(lastRequest().params.query, "原件");
  reply({ items: [item], total: 1, nextOffset: null });
  await filtering;
  const filteredRow = sidebar.tree.element.children[0].children[0].children[0];
  assert.equal(filteredRow.children[1].getAttribute("aria-description"), item.path);
  assert.equal(filteredRow.children[1].children.at(-1).textContent, item.name);
  const hideSelection = sidebar.tree.setFilter("不匹配");
  reply({ items: [], total: 0, nextOffset: null });
  await hideSelection;
  await create.click();
  assert.equal(lastRequest().method, "create");
  assert.deepEqual(lastRequest().params, { target: { path: "/" } });
  reply({});
  view.destroy();
  assert.ok(!view.stage.classList.contains("has-skill-capsules"));
  assert.deepEqual(view.stage.children, [frame]);
  assert.deepEqual(sidebarChanges, [sidebar.element, null]);
  assert.equal(view.notice.parentNode, view.wrapper);
  assert.deepEqual(errors, []);
});

test("打开失败保留原选择，连续点选按顺序执行并保留键盘焦点", async (t) => {
  const { container, options, errors, receive } = fixture(t, () => running);
  const view = new SkillView(container, cap(), options);
  await settled();
  const frame = view.stage.children[0];
  t.after(() => view.destroy());
  for (const onLoad of frame.listeners.load) onLoad();
  receive(frame, { type: "declare", version: 1, methods: ["ls", "list", "open"] });
  const sidebar = view.capsules;
  const lastRequest = () => frame.messages.filter(({ message }) => message.type === "capsule:internal:request").at(-1).message;
  const reply = (result) => receive(frame, { type: "response", id: lastRequest().id, result });
  const items = ["原画布", "被拒绝", "中间项", "最后一项"].map((name) => ({ id: name, name, kind: "editor", path: `/${name}` }));
  reply({ items, total: items.length, nextOffset: null });
  await settled();
  receive(frame, { type: "state", dirty: false, active: items[0] });
  const failed = sidebar.tree.choose(items[1]);
  assert.equal(sidebar.tree.selected.id, items[0].id);
  receive(frame, { type: "response", id: lastRequest().id, error: "当前修改未保存" });
  await failed;
  assert.equal(sidebar.tree.selected.id, items[0].id);
  assert.deepEqual(errors.map(({ message }) => message), ["当前修改未保存"]);
  const first = sidebar.tree.choose(items[1]);
  void sidebar.tree.choose(items[2]);
  void sidebar.tree.choose(items[3]);
  assert.equal(lastRequest().params.id, items[1].id);
  reply({ item: items[1] });
  await settled();
  assert.equal(lastRequest().params.id, items[3].id);
  const rows = () => sidebar.tree.element.children[0].children.map((node) => node.children[0].children[1]);
  const activeButton = rows().at(-1);
  activeButton.focus();
  reply({ item: items[3] });
  await first;
  assert.equal(sidebar.tree.selected.id, items[3].id);
  assert.equal(rows().at(-1), activeButton);
  assert.equal(globalThis.document.activeElement, rows().at(-1));
  const previousList = sidebar.tree.element.firstChild;
  const selectedPath = () => sidebar.tree.element.querySelector(".tree-row.selected")?.dataset.path;
  const newEditor = { ...items[0], id: "新画布", name: "新画布", path: "/新画布" };
  receive(frame, { type: "state", dirty: false, active: newEditor });
  assert.deepEqual(sidebar.tree.selected, newEditor);
  assert.equal(selectedPath(), items[3].path);
  await sidebar.receive(async () => ({ id: newEditor.id, path: "/目录/新画布" }));
  assert.equal(sidebar.tree.selected.path, "/目录/新画布");
  clearTimeout(sidebar.refreshTimer);
  const refreshing = sidebar.refreshView();
  const folder = { id: "目录", name: "目录", kind: "folder", path: "/目录", hasChildren: true };
  reply({ items: [...items, folder], total: items.length + 1, nextOffset: null });
  await settled();
  assert.equal(lastRequest().params.path, folder.path);
  assert.equal(sidebar.tree.element.firstChild, previousList);
  assert.equal(selectedPath(), items[3].path);
  reply({ items: [{ ...newEditor, path: "/目录/新画布" }], total: 1, nextOffset: null });
  await refreshing;
  assert.notEqual(sidebar.tree.element.firstChild, previousList);
  assert.equal(selectedPath(), "/目录/新画布");
  view.destroy();
});

test("已声明的页面仅在同 Skill 拖拽期间接收画布投放，并使用 iframe 坐标", async (t) => {
  const { container, options, receive, errors } = fixture(t, () => running);
  const view = new SkillView(container, cap(), options);
  const listenersBefore = transfers.dragListeners.size;
  t.after(() => { view.destroy(); transfers.drag = null; });
  await settled();
  const frame = view.stage.children[0];
  for (const onLoad of frame.listeners.load) onLoad();
  assert.deepEqual(view.stage.children, [frame]);
  receive(frame, { type: "declare", version: 1, methods: ["ls", "list", "open", "place"] });
  const { capsuleChannel: channel, capsules: sidebar } = view;
  const overlay = sidebar.frameDrop;
  frame.getBoundingClientRect = () => ({ left: 240, top: 80 });
  const lastRequest = () => frame.messages.filter(({ message }) => message.type === "capsule:internal:request").at(-1).message;
  const item = { id: "内图", name: "内图", kind: "image", path: "/项目/内图" };
  receive(frame, { type: "response", id: lastRequest().id, result: { items: [item], total: 1, nextOffset: null } });
  await settled();
  assert.equal(transfers.dragListeners.size, listenersBefore + 1);
  assert.equal(overlay.hidden, true);
  const data = new Map();
  let prevented = 0;
  const event = {
    clientX: 255, clientY: 104,
    dataTransfer: {
      get types() { return [...data.keys()]; },
      getData(type) { return data.get(type) || ""; },
      setData(type, value) { data.set(type, value); },
    },
    preventDefault() { prevented++; },
    stopPropagation() {},
  };
  transfers.beginInternal(event, {}, item);
  assert.equal(overlay.hidden, true);
  const select = sidebar.tree.element.children[0].children[0].children[0].children[1];
  assert.equal(select.draggable, true);
  for (const onDragStart of select.listeners.dragstart) onDragStart(event);
  assert.equal(transfers.drag.bridge, channel);
  assert.equal(overlay.hidden, false);
  for (const onDragOver of overlay.listeners.dragover) onDragOver({ ...event, dataTransfer: { types: ["text/plain"] } });
  assert.equal(prevented, 0);
  for (const onDragOver of overlay.listeners.dragover) onDragOver(event);
  assert.equal(event.dataTransfer.dropEffect, "copy");
  for (const onDrop of overlay.listeners.drop) onDrop(event);
  assert.equal(lastRequest().method, "place");
  assert.deepEqual(lastRequest().params, { item: { ...item, exportable: false }, point: { x: 15, y: 24 } });
  assert.equal(prevented, 2);
  assert.equal(overlay.hidden, true);
  receive(frame, { type: "response", id: lastRequest().id, result: {} });
  await settled();
  view.destroy();
  assert.equal(transfers.dragListeners.size, listenersBefore);
  assert.deepEqual(view.stage.children, [frame]);
  assert.deepEqual(errors, []);
});

test("启动前的迟到status不能卸载新协作iframe", async (t) => {
  let status = { ...registered, hasUI: false }, delayNext = false, release;
  const { container, options } = fixture(t, (input) => {
    if (input.action === "skill-start") { status = running; return status; }
    if (input.action === "skill-status" && delayNext) { delayNext = false; return new Promise((resolve) => { release = resolve; }); }
    return status;
  });
  const view = new SkillView(container, cap(), options);
  await settled();
  delayNext = true;
  const previous = view.refresh();
  await view.perform("skill-start");
  await settled();
  const frame = view.stage.children[0];
  assert.equal(frame.tag, "iframe");
  release(registered);
  await previous;
  assert.equal(view.stage.children[0], frame);
  assert.equal(view.status.state, "running");
});

test("切换cap卸载旧视图后，晚到status不能覆盖新cap或隐式停服务", async (t) => {
  let release, current = "旧工具";
  const { container, options, calls } = fixture(t, (input) => input.name === "旧工具" ? new Promise((resolve) => { release = resolve; }) : { ...running, session: { url: "http://127.0.0.1:12346/" } });
  const previous = new SkillView(container, cap("旧工具"), { ...options, isCurrent: () => current === "旧工具" });
  current = "新工具";
  previous.destroy();
  const next = new SkillView(container, cap("新工具"), { ...options, isCurrent: () => current === "新工具" });
  await settled();
  const wrapper = container.children[0], frame = next.stage.children[0];
  release(running);
  await settled();
  assert.equal(container.children[0], wrapper);
  assert.equal(next.stage.children[0], frame);
  assert.equal(previous.status, undefined);
  assert.equal(calls.some((input) => ["skill-start", "skill-stop"].includes(input.action)), false);
});

test("Workspace背景load和stat轮询保留Skill闭包、iframe和新版本提示", async (t) => {
  let updated = false;
  const { container, calls, options } = fixture(t, (input) => input.action === "stat" ? cap("工具", "commit-2") : { ...running, updateAvailable: updated });
  const workspace = Object.assign(Object.create(Workspace.prototype), {
    cap: cap(), content: container, mode: "skill", selection: 1, viewRequest: 0,
    onError: options.onError, onRun: options.onRun, inspector: { show() {} }, navigation: { update() {} }, chrome() {},
  });
  await workspace.load();
  await settled();
  const view = workspace.skillView, frame = view.stage.children[0];
  await workspace.load({ background: true });
  await settled();
  assert.equal(view.active(), true);
  assert.equal(workspace.skillView, view);
  assert.equal(view.stage.children[0], frame);
  updated = true;
  await workspace.refresh();
  await settled();
  assert.equal(workspace.skillView, view);
  assert.equal(view.stage.children[0], frame);
  assert.equal(view.status.updateAvailable, true);
  assert.match(view.updateText.textContent, /Skill 有新版本/);
  assert.equal(view.updateBar.parentNode, view.wrapper);
  assert.equal(view.updateButton.textContent, "更新并重载");
  assert.equal(calls.filter((input) => input.action === "skill-status").length, 3);
  assert.equal(calls.some((input) => ["skill-start", "skill-stop"].includes(input.action)), false);
});

test("新版提示允许一键重载，先检查草稿，重复点击仅发送一次，同址新会话也更换 iframe", async (t) => {
  let status = { ...running, session: { ...running.session, id: "old" }, updateAvailable: true, latestCommit: "commit-2" };
  let finish;
  const { container, options, calls, receive } = fixture(t, input => input.action === "skill-reload"
    ? new Promise(resolve => { finish = resolve; }) : status);
  const view = new SkillView(container, cap(), options);
  t.after(() => view.destroy());
  await settled();
  const frame = view.stage.firstChild;
  for (const onLoad of frame.listeners.load) onLoad();
  receive(frame, { type: "declare", version: 1, methods: ["locate", "prepare-leave"] });
  receive(frame, { type: "state", dirty: true });
  assert.match(view.updateText.textContent, /本机 commit-1 → 服务端 commit-2/);
  const reply = allowed => {
    const request = frame.messages.at(-1).message;
    assert.equal(request.method, "prepare-leave");
    assert.deepEqual(request.params, { reason: "close" });
    receive(frame, { type: "response", id: request.id, result: { allowed } });
  };
  const denied = view.updateButton.click();
  reply(false);
  await denied;
  assert.equal(view.stage.firstChild, frame);
  assert.ok(calls.every(input => input.action === "skill-status"));
  const approved = command(view, "更新并重载").action();
  receive(frame, { type: "state", dirty: false });
  reply(true);
  await settled();
  assert.equal(view.updateButton.disabled, true);
  assert.equal(view.stage.inert, true);
  await view.updateButton.click();
  assert.deepEqual(calls.filter(input => input.action !== "skill-status"), [
    { action: "skill-reload", name: "工具", sessionId: "old", latestCommit: "commit-2" },
  ]);
  status = { ...running, commit: "commit-2", session: { ...running.session, id: "new" } };
  finish(status);
  await approved;
  await settled();
  assert.notEqual(view.stage.firstChild, frame);
  assert.equal(view.stage.firstChild.src, running.session.url);
  assert.equal(view.stage.inert, false);
  assert.equal(view.updateBar.parentNode, null);
  assert.equal(command(view, "更新并重载"), undefined);
  assert.equal(view.controlsInfo().state, "clean");
});

test("重载失败保留旧页面和错误，其他工作台与未知会话只提示处理位置", async (t) => {
  let status = { ...running, updateAvailable: true, latestCommit: "commit-2", latestHasUI: false };
  const { container, options, calls } = fixture(t, input => input.action === "skill-reload"
    ? Response.json({ error: "本机工作目录有修改" }, { status: 409 }) : status);
  const view = new SkillView(container, cap(), options);
  t.after(() => view.destroy());
  await settled();
  const frame = view.stage.firstChild;
  assert.equal(view.updateButton.textContent, "关闭并更新");
  await view.updateButton.click();
  await settled();
  assert.equal(view.stage.firstChild, frame);
  assert.match(view.notice.textContent, /本机工作目录有修改/);
  assert.equal(view.updateButton.disabled, false);
  assert.equal(view.stage.inert, false);
  status = { ...status, peer: true, session: { ...running.session, ownerPort: 5185 } };
  await view.refresh();
  assert.match(view.updateText.textContent, /5185/);
  assert.ok(view.updateButton.classList.contains("hidden"));
  await view.updateButton.click();
  status = { ...status, state: "unknown", peer: false };
  await view.refresh();
  assert.ok(view.updateButton.classList.contains("hidden"));
  await view.updateButton.click();
  assert.equal(calls.filter(input => input.action === "skill-reload").length, 1);
});

test("其他窗口重载时保留有草稿的旧页面，解除草稿后再接入新会话", async (t) => {
  let status = { ...running, session: { ...running.session, id: "old" } };
  const { container, options, calls, receive, errors } = fixture(t, () => status);
  const view = new SkillView(container, cap(), options);
  t.after(() => view.destroy());
  await settled();
  const frame = view.stage.firstChild;
  for (const onLoad of frame.listeners.load) onLoad();
  receive(frame, { type: "declare", version: 1, methods: ["locate"] });
  receive(frame, { type: "state", dirty: true });
  status = { ...running, commit: "commit-2", session: { ...running.session, id: "new" } };
  await view.refresh();
  assert.match(view.updateText.textContent, /请先备份/);
  await view.updateButton.click();
  assert.match(errors[0].message, /保存当前修改/);
  assert.equal(view.stage.firstChild, frame);
  assert.equal(view.hasDirty(), true);
  receive(frame, { type: "state", dirty: false });
  await view.updateButton.click();
  assert.notEqual(view.stage.firstChild, frame);
  assert.equal(view.updateBar.parentNode, null);
  assert.ok(calls.every(input => input.action === "skill-status"));
});

test("未保存 Skill 由当前 iframe 阻止跨节点和源码导航，允许后才卸载", async (t) => {
  const { container, element, options, errors, receive } = fixture(t, (input) => input.action === "entries"
    ? { items: [], total: 0, nextOffset: null }
    : running);
  const main = element("main"), title = element("header"), commands = element("div");
  title.append(commands);
  main.append(title, container);
  let visible = false;
  const workspace = Object.assign(Object.create(Workspace.prototype), {
    cap: cap(), content: container, mode: "skill", selection: 1, viewRequest: 0,
    header: { element: title, commands, place: DocumentHeader.prototype.place },
    editor: { hasDirty: () => false, close() {} }, onRun: options.onRun, onError: options.onError, chrome() {},
    inspector: { context() {} }, navigation: { hide() { visible = false; }, update() { visible = true; }, setMode() {} },
  });
  await workspace.load();
  await settled();
  const view = workspace.skillView;
  const frame = view.stage.children[0];
  t.after(() => view.destroy());
  for (const onLoad of frame.listeners.load) onLoad();
  receive(frame, { type: "declare", version: 1, methods: ["ls", "prepare-leave"] });
  assert.equal(view.capsules.element.firstChild, title);
  assert.deepEqual(title.children, [view.capsules.toolbar, commands]);
  const lastRequest = () => frame.messages.filter(({ message }) => message.type === "capsule:internal:request").at(-1).message;
  const reply = (result) => receive(frame, { type: "response", id: lastRequest().id, result });
  reply({ items: [], total: 0, nextOffset: null });
  receive(frame, { type: "state", dirty: true }, "http://127.0.0.1:9");
  assert.equal(workspace.hasDirty(), false);
  receive(frame, { type: "state", dirty: true });
  assert.equal(workspace.hasDirty(), true);
  assert.equal(view.controlsInfo().state, "dirty");
  const folder = workspace.showFiles();
  await settled();
  assert.equal(lastRequest().method, "prepare-leave");
  assert.deepEqual(lastRequest().params, { reason: "source" });
  reply({ allowed: false });
  assert.equal(await folder, false);
  const other = workspace.select({ name: "另一知识节点", kind: "markdown" });
  await settled();
  assert.deepEqual(lastRequest().params, { reason: "switch" });
  reply({ allowed: false });
  assert.equal(await other, false);
  assert.equal(workspace.skillView, view);
  assert.equal(view.stage.children.includes(frame), true);
  assert.equal(visible, false);
  const accepted = workspace.showFiles();
  await settled();
  receive(frame, { type: "state", dirty: false });
  reply({ allowed: true });
  assert.equal(await accepted, true);
  assert.equal(workspace.skillView, null);
  assert.deepEqual(main.children, [title, container]);
  assert.deepEqual(title.children, [commands]);
  assert.equal(workspace.hasDirty(), false);
  assert.equal(visible, true);
  assert.deepEqual(errors, []);
});

test("标题直接提供未注册与安全升级操作，运行时显示本机注册信息", async (t) => {
  let status = { state: "unregistered", registered: false, latestHasUI: false };
  const { container, options, calls } = fixture(t, (input) => {
    if (input.action === "skill-register") status = { ...registered, hasUI: false };
    return status;
  });
  const view = new SkillView(container, cap(), options);
  await settled();
  t.after(() => view.destroy());
  const getRegistration = () => view.controlsInfo().registration;
  assert.equal(getRegistration().label, "注册到本机");
  await getRegistration().action();
  await settled();
  assert.equal(calls.filter(({ action }) => action === "skill-register").length, 1);
  assert.equal(getRegistration().label, "本机注册");
  status = { ...running, updateAvailable: true, latestCommit: "commit-2" };
  await view.refresh();
  assert.equal(getRegistration().label, "本机注册");
  assert.equal(getRegistration().information.values.includes("可用提交：commit-2"), true);
  status = { ...status, state: "stopped" };
  await view.refresh();
  assert.equal(getRegistration().label, "注册新版本");
  assert.equal(typeof getRegistration().action, "function");
});

test("纯 CLI Skill 默认隐藏源码导航，文件概览显示后可切回 Skill", async (t) => {
  const { container, options, calls, errors } = fixture(t, (input) => input.action === "entries"
    ? { items: [], total: 0, nextOffset: null }
    : { ...registered, hasUI: false });
  let visible = true;
  const workspace = Object.assign(Object.create(Workspace.prototype), {
    cap: cap(), content: container, mode: "skill", selection: 1, viewRequest: 0,
    onError: options.onError, onRun: options.onRun, inspector: { context() {} },
    navigation: { hide() { visible = false; }, update() { visible = true; }, setMode() {} }, chrome() {},
  });
  await workspace.load();
  assert.equal(visible, false);
  assert.equal(calls.some(({ action }) => action === "entries"), false);
  await workspace.showFiles();
  assert.equal(visible, true);
  assert.equal(container.children[0].className, "files-view");
  await workspace.showSkill();
  assert.equal(visible, false);
  assert.equal(container.children[0].className, "skill-view");
  assert.deepEqual(errors, []);
  workspace.skillView.destroy();
});

test("仅CLI的正常Skill不占额外栏，路径与运行信息由标题菜单按需提供", async (t) => {
  const cli = { command: "node", entry: "scripts/cli.mjs", cwd: "/local/work", state: "/local/state" };
  const { container, options } = fixture(t, () => ({ ...registered, hasUI: false, cli }));
  let changes = 0;
  const view = new SkillView(container, cap(), { ...options, onControlsChanged: () => { changes++; } });
  await settled();
  const controls = view.controlsInfo();
  assert.equal(controls.state, "clean");
  assert.equal(view.notice.classList.contains("hidden"), true);
  assert.deepEqual(view.wrapper.children, [view.notice, view.stage]);
  assert.equal(command(view, "启动协作页面"), undefined);
  assert.equal(command(view, "关闭协作页面"), undefined);
  assert.match(command(view, "CLI 与本机状态").information.values.join("\n"), /CAPSULE_SKILL_STATE=\/local\/state/);
  assert.ok(changes > 0);
});

test("标题菜单反映操作忙碌和异常，过期入口不能操作后来选择", async (t) => {
  let finish;
  const { container, options, calls } = fixture(t, (input) => input.action === "skill-start" ? new Promise((resolve) => { finish = resolve; }) : registered);
  let current = true;
  const view = new SkillView(container, cap(), { ...options, isCurrent: () => current });
  await settled();
  const run = command(view, "运行 Skill CLI"), start = command(view, "启动协作页面");
  assert.equal(start.disabled, true);
  assert.equal(view.controlsInfo().state, "loading");
  assert.equal(view.controlsInfo().statusText, "启动中");
  assert.equal(command(view, "启动协作页面").disabled, true);
  await start.action();
  assert.equal(calls.filter((input) => input.action === "skill-start").length, 1);
  current = false;
  finish(running);
  await settled();
  await run.action();
  await start.action();
  assert.equal(calls.filter((input) => input.action === "skill-start").length, 1);
  assert.equal(view.controlsInfo(), null);
});

test("首次选择未注册Skill使用最新入口，启动失败只尝试一次并给出手动入口", async t => {
  const latest = {state:"unregistered", registered:false, latestHasUI:true};
  const {container,options,calls} = fixture(t, input => input.action === "skill-start"
    ? Response.json({error:"缺少本机依赖"},{status:409}) : latest);
  const view = new SkillView(container,cap(),options);
  await settled();
  await view.refresh();
  assert.equal(calls.filter(x=>x.action==="skill-start").length,1);
  assert.match(view.notice.textContent,/缺少本机依赖/);
  assert.ok(command(view,"启动协作页面"));
});

test("另一个本机工作台持有页面时直接嵌入，收起与轮询都不会重启", async t => {
  const peer = {...running,peer:true,session:{...running.session,ownerPort:5185}};
  const {container,options,calls} = fixture(t, () => peer);
  const view = new SkillView(container,cap(),options);
  await settled();
  assert.equal(view.stage.children[0].src,running.session.url);
  await command(view,"收起协作页面").action();
  await view.refresh();
  assert.equal(view.stage.children.length,0);
  await command(view,"显示协作页面").action();
  assert.equal(view.stage.children[0].src,running.session.url);
  assert.ok(calls.every(x=>x.action==="skill-status"));
});

test("只声明 locate 的表格可在 iframe 就绪前接收定位，不占用内部侧栏", async (t) => {
  const { container, options, receive, errors } = fixture(t, () => running);
  const view = new SkillView(container, cap("品牌图文任务分配表"), options);
  t.after(() => view.destroy());
  const key = "任务分配表/R10C5-成品图片@main.10.5";
  view.locate(key);
  await settled();
  const frame = view.stage.children[0];
  assert.equal(frame.allow, "clipboard-write 'src'");
  for (const onLoad of frame.listeners.load) onLoad();
  receive(frame, { type: "declare", version: 1, methods: ["locate"] });
  assert.deepEqual(view.stage.children, [frame]);
  const request = frame.messages.at(-1).message;
  assert.equal(request.method, "locate");
  assert.deepEqual(request.params, { key });
  receive(frame, { type: "response", id: request.id, result: { key } });
  await settled();
  assert.deepEqual(errors, []);
  view.locate(key);
  receive(frame, { type: "response", id: frame.messages.at(-1).message.id, error: "原行已删除" });
  await settled();
  assert.equal(errors[0].message, "原行已删除");
});
