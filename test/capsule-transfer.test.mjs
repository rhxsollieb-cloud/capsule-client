import test from "node:test";
import assert from "node:assert/strict";
import { CapsuleTransfers, transfers as sharedTransfers } from "../web/capsule-transfer.mjs";
import { setIdentity } from "../web/permissions.mjs";
import { SkillCapsules } from "../web/skill-capsules.mjs";

function dragEvent() {
  const data = new Map();
  return {
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
    dataTransfer: {
      get types() { return [...data.keys()]; },
      setData: (type, value) => data.set(type, value),
      getData: (type) => data.get(type) || "",
    },
  };
}

function account(t) {
  setIdentity({ principal: { id: "author" }, permissions: { create: true } });
  t.after(() => setIdentity(undefined));
}

function outerDrag(transfers, label, fields = {}) {
  const event = Object.assign(new Event("dragstart"), dragEvent());
  const select = new EventTarget();
  transfers.bindExternalRow(new EventTarget(), select, { name: label, kind: "image", ...fields });
  select.dispatchEvent(event);
  return event.dataTransfer.getData("application/x-capsule-external");
}

test("HTML 拖入 Skill 按版本读取 index.html，拖出时保留 HTML 类型和首页原件", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const page = { name: "报表", kind: "html", commit: "v1", token: "t1" };
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "/ui/action") return Response.json(page);
    const query = new URL(url, "http://localhost").searchParams;
    assert.equal(query.get("entry"), "index.html");
    assert.equal(query.get("version"), "t1");
    return new Response("<h1>报表</h1>", { headers: { "X-Capsule-Commit": "v1" } });
  });
  const bridge = { async request(method, params) {
    if (method === "import") return params.file;
    assert.equal(method, "export");
    return { name: "报表副本", kind: page.kind, file: params.item.file };
  } };
  const file = await transfers.dropFromFrame(outerDrag(transfers, page.name, page), bridge, { path: "/" });
  assert.equal(file.name, "index.html");
  assert.equal(await file.text(), "<h1>报表</h1>");
  const drag = dragEvent();
  transfers.bindOuter(new EventTarget(), { onExport: (draft) => draft });
  transfers.beginInternal(drag, bridge, { id: "test", name: "报表副本", kind: page.kind, file });
  const draft = await transfers.prepareExport(drag.dataTransfer.getData("application/x-capsule-internal"), "/");
  assert.equal(draft.kind, "html");
  assert.equal(draft.file, file);
});

test("拖入只读外层胶囊的指定版本并转交副本，拖拽不能重放", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const requested = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requested.push({ url, options });
    if (url === "/ui/action") return Response.json({ name: "参考.png", kind: "image", description: "参考图", commit: "source-revision", token: "source-token" });
    return new Response("original", { headers: { "Content-Type": "image/png", "X-Capsule-Commit": "source-revision" } });
  });
  const calls = [];
  const bridge = { async request(method, params) { calls.push({ method, params }); return "stored-locally"; } };
  const ticket = outerDrag(transfers, "参考.png");
  const target = { area: "canvas", x: 12, y: 34, editorId: "active-editor" };
  assert.equal(await transfers.dropFromFrame(ticket, bridge, target), "stored-locally");
  assert.deepEqual(JSON.parse(requested[0].options.body), { action: "stat", name: "参考.png" });
  assert.equal(new URL(requested[1].url, "http://127.0.0.1").searchParams.get("version"), "source-token");
  assert.equal(calls[0].method, "import");
  assert.deepEqual(calls[0].params.source, { name: "参考.png", kind: "image", description: "参考图", commit: "source-revision" });
  assert.equal(await calls[0].params.file.text(), "original");
  assert.deepEqual(calls[0].params.target, target);
  await assert.rejects(transfers.dropFromFrame(ticket, bridge, target), /拖拽已失效/u);
  assert.equal(requested.length, 2);
});

test("拖出按 Skill 指定的格式交给新建表单，拖拽本身没有知识库写操作", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  t.mock.method(globalThis, "fetch", () => assert.fail("拖拽无需访问知识库"));
  const file = new File(["exported"], "作品副本.png", { type: "image/png" });
  const item = { id: "native-node", name: "自定义节点", kind: "custom-kind" };
  const bridge = { async request(method, values) {
    assert.equal(method, "export");
    assert.deepEqual(values, { item });
    return { name: file.name, kind: "image", description: "生成的副本", file };
  } };
  let draft;
  transfers.bindOuter(new EventTarget(), { onExport: (value) => { draft = value; } });
  const drag = dragEvent();
  transfers.beginInternal(drag, bridge, item);
  const ticket = drag.dataTransfer.getData("application/x-capsule-internal");
  await transfers.prepareExport(ticket, "/作品");
  assert.deepEqual(draft, { parentPath: "/作品", name: file.name, kind: "image", description: "生成的副本", file });
  await assert.rejects(transfers.prepareExport(ticket, "/作品"), /拖拽已失效/u);
});

test("内部移动留在同一 Skill，身份切换会撤销拖拽", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const item = { id: "local", path: "/旧位置", kind: "custom-kind", name: "胶囊" };
  const calls = [];
  const bridge = { async request(method, values) { calls.push({ method, values }); } };
  let drag = dragEvent();
  transfers.beginInternal(drag, bridge, item);
  await transfers.dropInside(drag, bridge, { path: "/新版" });
  assert.deepEqual(calls, [{ method: "move", values: { item, target: { path: "/新版" } } }]);
  drag = dragEvent();
  transfers.beginInternal(drag, bridge, item);
  await assert.rejects(transfers.dropInside(drag, {}, { path: "/另一个 Skill" }), /同一个 Skill/u);
  drag = dragEvent();
  transfers.beginInternal(drag, bridge, item);
  setIdentity({ principal: { id: "changed" }, permissions: { create: true } });
  await assert.rejects(transfers.dropInside(drag, bridge, { path: "/新版" }), /会话已变化/u);
  assert.equal(calls.length, 1);
});

test("跨 iframe 落点由 Skill 判定，无目标时不读取外层原件", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  t.mock.method(globalThis, "fetch", () => assert.fail("未接受的落点不得读取知识库"));
  const point = { x: 37, y: 99 };
  const dispositions = [];
  const methods = { allowImport: true, allowPlace: true };
  const bridge = { async request(method, params) {
    assert.equal(method, "drop-target");
    assert.deepEqual(params, { point });
    return null;
  } };
  const unsubscribe = transfers.watchDrag(() => dispositions.push(transfers.canDropOnFrame(bridge, methods)));
  const event = dragEvent();
  event.dataTransfer.setData("application/x-capsule-external", outerDrag(transfers, "源.png"));
  assert.equal(transfers.canDropOnFrame(bridge, methods, event), true);
  await transfers.dropOnFrame(event, bridge, point);
  assert.deepEqual(dispositions, [true, false]);
  assert.equal(event.prevented, true);
  unsubscribe();

  const internal = dragEvent();
  const item = { id: "generated", name: "模板", kind: "template" };
  const local = { async request(method, params) {
    assert.equal(method, "place");
    assert.deepEqual(params, { item, point });
  } };
  transfers.beginInternal(internal, local, item);
  assert.equal(transfers.canDropOnFrame(bridge, methods, internal), false);
  assert.equal(transfers.canDropOnFrame(local, methods, internal), true);
  await transfers.dropOnFrame(internal, local, point);
});

test("可选预检收到版本锁定的 HEAD 信息，拒绝时不下载原件", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/ui/action") {
      calls.push("stat");
      return Response.json({ name: "图.png", kind: "image", description: "参考", commit: "revision", token: "token" });
    }
    assert.equal(options.method, "HEAD");
    calls.push("HEAD");
    assert.equal(new URL(url, "http://127.0.0.1").searchParams.get("version"), "token");
    return new Response(null, { headers: { "Content-Type": "image/png", "Content-Length": "12345", "X-Capsule-Commit": "revision" } });
  });
  const target = { path: "/项目" };
  const bridge = { async request(method, params) {
    calls.push(method);
    assert.equal(method, "accept");
    assert.deepEqual(params, { source: { name: "图.png", kind: "image", description: "参考", commit: "revision", filename: "图.png", mime: "image/png", size: 12345 }, target });
    return { accepted: false, reason: "此处不接收该图片" };
  } };
  await assert.rejects(transfers.dropFromFrame(outerDrag(transfers, "图.png"), bridge, target, { allowAccept: true }), /不接收/u);
  assert.deepEqual(calls, ["stat", "HEAD", "accept"]);
});

test("预检通过后才读取文件；原件版本变化时不交付给适配器", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/ui/action") {
      calls.push("stat");
      return Response.json({ name: "图.png", kind: "image", commit: "revision", token: "token" });
    }
    calls.push(options.method || "GET");
    return new Response(null, { headers: { "X-Capsule-Commit": options.method === "HEAD" ? "revision" : "changed" } });
  });
  const bridge = { async request(method) { calls.push(method); return { accepted: true }; } };
  await assert.rejects(transfers.dropFromFrame(outerDrag(transfers, "图.png"), bridge, { path: "/" }, { allowAccept: true }), /版本已变化/u);
  assert.deepEqual(calls, ["stat", "HEAD", "accept", "GET"]);
});

test("无挂载行拖出后明确要求选择父位置，内部无效移动不提供落点", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const outer = new EventTarget(), selected = new EventTarget();
  const file = new File(["副本"], "作品.png", { type: "image/png" });
  const bridge = { async request() { return { name: file.name, kind: "image", file }; } };
  const drafts = new Promise((resolve) => { transfers.bindOuter(new EventTarget(), { onExport: resolve }); });
  transfers.bindExternalRow(outer, selected, { name: "未挂载目标", kind: "text" });
  const drag = dragEvent();
  transfers.beginInternal(drag, bridge, { path: "/甲/原件" });
  for (const path of ["/甲", "/甲/原件", "/甲/原件/子项"])
    assert.equal(transfers.canDropInside(drag, { bridge, target: { path } }), false);
  assert.equal(transfers.canDropInside(drag, { bridge, target: { path: "/乙" } }), true);
  outer.dispatchEvent(Object.assign(new Event("drop"), drag));
  assert.equal((await drafts).parentPath, null);
});

test("外层只读目标拒绝发布且不冒泡，目标可编辑时提示复制并清理反馈", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const root = new EventTarget(), readonly = new EventTarget(), writable = new EventTarget();
  const classes = new Set();
  writable.classList = { add: (value) => classes.add(value), remove: (value) => classes.delete(value) };
  let exports = 0;
  const drafted = new Promise((resolve) => transfers.bindOuter(root, { onExport: resolve }));
  transfers.bindExternalRow(readonly, new EventTarget(), { name: "只读", path: "/只读", permissions: { read: true, edit: false } });
  transfers.bindExternalRow(writable, new EventTarget(), { name: "可写", path: "/可写", permissions: { read: true, edit: true } });
  const file = new File(["copy"], "作品.png", { type: "image/png" });
  const bridge = { async request() { exports++; return { name: file.name, kind: "image", file }; } };
  const drag = dragEvent();
  transfers.beginInternal(drag, bridge, { id: "local", kind: "image" });
  const denied = Object.assign(new Event("dragover"), drag);
  readonly.dispatchEvent(denied);
  assert.equal(denied.stopped, true);
  assert.equal(denied.prevented, false);
  assert.equal(denied.dataTransfer.dropEffect, "none");
  const rejectedDrop = Object.assign(new Event("drop"), drag);
  readonly.dispatchEvent(rejectedDrop);
  if (!rejectedDrop.stopped) root.dispatchEvent(Object.assign(new Event("drop"), drag));
  assert.equal(exports, 0);
  const accepted = Object.assign(new Event("dragover"), drag);
  writable.dispatchEvent(accepted);
  assert.equal(accepted.prevented, true);
  assert.equal(accepted.dataTransfer.dropEffect, "copy");
  assert.ok(classes.has("skill-capsule-drop-target"));
  writable.dispatchEvent(Object.assign(new Event("drop"), drag));
  assert.equal((await drafted).parentPath, "/可写");
  assert.equal(exports, 1);
  assert.equal(classes.size, 0);
});

test("落在自身或后代的内部拖拽不会交给根目录", async (t) => {
  account(t);
  t.after(() => sharedTransfers.clearDrag());
  const requests = [], effects = [];
  const bridge = { async request(method) { requests.push(method); } };
  const sidebar = Object.assign(Object.create(SkillCapsules.prototype), {
    bridge, supports: () => true, highlight: (element) => effects.push(element), receive: (drop) => drop(),
  });
  const root = new EventTarget(), child = new EventTarget();
  sidebar.bindDrop(root, { path: "/" });
  sidebar.bindDrop(child, { path: "/素材/来源/子项" });
  const drag = dragEvent();
  sharedTransfers.beginInternal(drag, bridge, { id: "source", path: "/素材/来源", name: "来源", kind: "image" });
  const hover = Object.assign(new Event("dragover"), drag);
  child.dispatchEvent(hover);
  assert.equal(hover.stopped, true);
  assert.equal(hover.dataTransfer.dropEffect, "none");
  const drop = Object.assign(new Event("drop"), drag);
  child.dispatchEvent(drop);
  if (!drop.stopped) root.dispatchEvent(Object.assign(new Event("drop"), drag));
  assert.deepEqual(requests, []);
  assert.equal(effects.at(-1), null);
});

test("拖拽期间已显示的来源提交发生变化时不会读取新原件", async (t) => {
  account(t);
  const transfers = new CapsuleTransfers();
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    seen.push(url);
    return Response.json({ name: "图.png", kind: "image", commit: "new-revision", token: "latest" });
  });
  const bridge = { async request() { assert.fail("版本变化后不能交付副本"); } };
  await assert.rejects(transfers.dropFromFrame(outerDrag(transfers, "图.png", { commit: "shown-revision" }), bridge, { path: "/" }), /来源胶囊已变化/u);
  assert.deepEqual(seen, ["/ui/action"]);
});

test("拖拽双向使用当前注册版本的通道规则，拒绝后不交付", async t => {
  account(t);
  const transfers = new CapsuleTransfers();
  t.mock.method(globalThis, "fetch", async url => url === "/ui/action"
    ? Response.json({ name: "来源", kind: "image", description: "图", commit: "rev", token: "tok" })
    : new Response("bytes", { headers: { "X-Capsule-Commit": "rev" } }));
  const bridge = {
    channels: { import: [{ use: "limit-bytes", bytes: 3 }], export: [{ use: "prefix-description", prefix: "发布 " }] },
    async request(method) {
      assert.equal(method, "export");
      return { name: "副本", kind: "image", description: "图", file: new File(["bytes"], "图.png") };
    },
  };
  await assert.rejects(transfers.dropFromFrame(outerDrag(transfers, "来源"), bridge, {}), /大小限制/);
  transfers.onExport = draft => draft;
  const drag = dragEvent();
  transfers.beginInternal(drag, bridge, { id: "123", kind: "image" });
  const draft = await transfers.prepareExport(drag.dataTransfer.getData("application/x-capsule-internal"), "/");
  assert.equal(draft.description, "发布 图");
});
