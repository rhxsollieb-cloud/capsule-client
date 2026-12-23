import assert from "node:assert/strict";
import test from "node:test";
import { Workspace } from "../web/workspace.mjs";
import { TextEditor } from "../web/editor.mjs";

function element(tag) {
  return {
    tag, children: [], events: {}, classList: { toggle() {} },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(event, listener) { this.events[event] = listener; },
    setAttribute(name, value) { this[name] = value; },
    querySelectorAll() { return []; },
    remove() { this.removed = true; },
  };
}

function setup(t, open) {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  const cap = { name: "阅读计划", kind: "html", token: "v1", commit: "one", permissions: { read: true, edit: true } };
  const calls = [], errors = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const data = JSON.parse(options.body);
    calls.push(data);
    if (data.action === "stat") return Response.json(cap);
    if (data.action === "html-open") return Response.json(await (open?.() ?? { id: "page", url: "http://127.0.0.1:1234/page/index.html" }));
    if (data.action === "html-close") return Response.json({ active: false });
    if (data.action === "read") return Response.json({ ...cap, entry: data.entry, body: "<p>初始页</p>",
      lines: { from: 1, to: 1, total: 1, nextLine: null, truncated: false } });
    throw new Error("未预期的操作 " + data.action);
  });
  const ws = Object.assign(Object.create(Workspace.prototype), {
    selection: 0, navigationRequest: 0, viewRequest: 0, content: element("main"),
    navigation: { hide() {}, show() {}, selectEntry() {} }, inspector: { show() {}, context() {} },
    header: { update(model) { this.model = model; } }, onError: error => errors.push(error),
  });
  ws.editor = new TextEditor({
    createLease: () => ({ state: { status: "idle" }, release() { this.proof = null; }, async acquire() { return this.proof = "lease"; } }),
    onDirty: () => ws.chrome(),
  });
  t.after(() => { ws.htmlView?.destroy(); assert.deepEqual(errors, []); });
  return { ws, calls, cap };
}

test("HTML 首页默认隔离预览，切换源码和草稿不隐式保存，手动选择子页面后释放旧地址", async t => {
  const { ws, calls, cap } = setup(t);
  await ws.select(cap);
  assert.equal(ws.entry, "index.html");
  const frame = ws.htmlView.frame;
  assert.equal(frame.sandbox, "allow-scripts");
  assert.equal(frame.referrerPolicy, "no-referrer");
  assert.equal(ws.header.model.controls.modeTitle, "占用并编辑 HTML 源码");
  await ws.header.model.controls.toggleMode();
  assert.equal(frame.removed, true);
  assert.equal(ws.editor.current.mode, "edit");
  const input = ws.editor.current.input;
  input.value = "<p>新稿</p>";
  input.events.input();
  assert.equal(ws.header.model.controls.modeTitle, "预览 HTML");
  await ws.header.model.controls.toggleMode();
  assert.equal(ws.editor.lease.proof, null);
  assert.equal(ws.htmlView.controlsInfo().state, "dirty");
  assert.deepEqual(calls.at(-1), { action: "html-open", name: cap.name, entry: "index.html", token: "v1", body: input.value });
  await ws.openFile("pages/help.HTM");
  assert.equal(ws.mode, "html");
  assert.equal(calls.at(-1).entry, "pages/help.HTM");
  assert.equal(calls.at(-1).body, undefined);
  assert.equal(calls.filter(c => c.action === "html-close").length, 2);
  assert.equal(ws.editor.hasDirty(cap.name, "index.html"), true);
  await ws.openFile("assets/app.js");
  assert.equal(ws.mode, "content");
  assert.equal(ws.htmlView, null);
});

test("后台发现新提交保留交互页面，显式加载才替换，撤权立即卸载", async t => {
  const { ws, calls, cap } = setup(t);
  await ws.select(cap);
  const original = ws.htmlView;
  Object.assign(cap, { token: "v2", commit: "two", permissions: { read: true, edit: false } });
  await ws.refresh();
  assert.equal(original, ws.htmlView);
  assert.match(original.notice.children[0].textContent, /已发布新版本/);
  assert.equal(ws.header.model.controls.modeTitle, "查看 HTML 源码");
  await original.notice.children[1].events.click();
  assert.notEqual(original, ws.htmlView);
  assert.equal(original.frame.removed, true);
  assert.equal(calls.at(-1).token, "v2");
  cap.permissions = { read: false, edit: false };
  await ws.refresh();
  assert.equal(ws.htmlView.frame.removed, true);
  assert.equal(ws.header.model.controls.toggleMode, undefined);
  assert.equal(calls.at(-1).action, "html-close");
});

test("切换文件后迟到的打开回执只撤销预览，不替换后来文件", async t => {
  let ready, finish;
  const requested = new Promise(resolve => { ready = resolve; });
  const { ws, calls, cap } = setup(t, () => new Promise(resolve => { finish = resolve; ready(); }));
  const pending = ws.select(cap);
  await requested;
  await ws.openFile("style.css");
  finish({ id: "late", url: "http://127.0.0.1:1234/late/index.html" });
  await pending;
  assert.deepEqual(calls.at(-1), { action: "html-close", id: "late" });
  assert.equal(ws.editor.current.entry, "style.css");
  assert.equal(ws.htmlView, null);
});
