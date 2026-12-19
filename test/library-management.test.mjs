import test from "node:test";
import assert from "node:assert/strict";
import { LibraryManagement } from "../web/library-management.mjs";
import { setIdentity } from "../web/permissions.mjs";
import { leaseReply } from "./leaseFixture.mjs";

const settled = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, respond, callbacks = {}) {
  const previous = globalThis.document;
  const element = (tag) => ({
    tag, children: [], listeners: {}, attributes: {}, value: "", disabled: false,
    get isConnected() { return this.root || Boolean(this.parent?.isConnected); },
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } },
    replaceChildren(...children) { for (const child of this.children) child.parent = null; this.children = []; this.append(...children); },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
    dispatch(type) { return Promise.all((this.listeners[type] || []).map((listener) => listener({ preventDefault() {} }))); },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); this.parent = null; },
  });
  globalThis.document = { createElement: element };
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  const dialog = element("dialog");
  dialog.root = true;
  dialog.close = () => { dialog.open = false; };
  const views = [];
  const dialogs = {
    element: dialog,
    form() {
      dialog.close();
      const view = Object.fromEntries(["form", "fields", "error", "actions"].map((name) => [name, element(name === "form" ? "form" : "div")]));
      view.form.append(view.fields, view.error, view.actions);
      dialog.replaceChildren(view.form);
      views.push(view);
      return view;
    },
    show() { dialog.open = true; },
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", (_url, options) => {
    const input = JSON.parse(options.body);
    if (input.action.startsWith("lease-")) return Promise.resolve(Response.json(leaseReply(input)));
    calls.push(input);
    return Promise.resolve(respond(input)).then((value) => value instanceof Response ? value : Response.json(value));
  });
  const pending = [];
  const unlinked = [];
  const manager = new LibraryManagement({ dialogs, draftState: () => ({}), onPending: (event) => pending.push(event), onUnlinked: (item) => unlinked.push(item), ...callbacks });
  return { manager, views, dialog, calls, pending, unlinked };
}

function find(root, predicate) {
  if (predicate(root)) return root;
  for (const child of root.children) {
    const result = find(child, predicate);
    if (result) return result;
  }
}

const preview = (name, extra = {}) => ({ name, token: `${name}-version`, mountsToken: `${name}-mounts`, mounts: [], blockedBy: [], blockedReasons: [], ...extra });
const confirmation = (view) => find(view.fields, (element) => element.tag === "input");
const submitButton = (view) => find(view.actions, (element) => element.type === "submit");

test("重命名先核对全部位置，修改目标后重新预演，双击只提交一次", async (t) => {
  const saved = [];
  const { manager, views, calls } = fixture(t, (input) => {
    if (input.action === "rename-preview") return { name: input.name, targetName: input.to, token: "body", mountsToken: "paths",
      affectedPositions: [{ from: "/原文.md/图片", path: "/" + input.to + "/图片", name: "图片" }], canApply: true, blockedReasons: [] };
    return { name: input.preview.targetName, previousName: input.preview.name, eventId: "receipt", movedPositions: input.preview.affectedPositions };
  }, { onRenamed: (result) => saved.push(result) });
  await manager.open("rename", { name: "原文.md", kind: "markdown" });
  const [view] = views;
  const name = confirmation(view);
  assert.equal(submitButton(view).disabled, true);
  for (const target of ["初稿.md", "定稿.md"]) {
    name.value = target;
    await name.dispatch("input");
    await view.form.dispatch("submit");
    assert.equal(submitButton(view).textContent, "确认重命名");
    assert.ok(find(view.fields, (el) => el.textContent === "/原文.md/图片 → /" + target + "/图片"));
  }
  await Promise.all([view.form.dispatch("submit"), view.form.dispatch("submit")]);
  assert.deepEqual(calls.map((call) => call.action), ["rename-preview", "rename-preview", "rename"]);
  assert.equal(calls.at(-1).preview.mountsToken, "paths");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, "定稿.md");
});

test("改名保留未保存草稿，编辑会话阻塞时只允许重新预览，未知提交不重试", async (t) => {
  let dirty = true, busy = true;
  const { manager, views, calls } = fixture(t, (input) => {
    if (input.action === "rename-preview") return { name: input.name, targetName: input.to, canApply: !busy,
      affectedPositions: [], blockedReasons: busy ? ["Office 编辑未关闭"] : [] };
    return Response.json({ error: "超时", uncertain: true, eventId: "e1" }, { status: 502 });
  }, { draftState: () => ({ dirty }) });
  await manager.open("rename", { name: "文件.docx", kind: "word" });
  const [view] = views;
  confirmation(view).value = "新文件.docx";
  await confirmation(view).dispatch("input");
  await view.form.dispatch("submit");
  assert.equal(calls.length, 0);
  assert.match(view.error.textContent, /未保存/);
  dirty = false;
  await view.form.dispatch("submit");
  assert.match(view.error.textContent, /Office/);
  busy = false;
  await view.form.dispatch("submit");
  await view.form.dispatch("submit");
  await view.form.dispatch("submit");
  assert.equal(submitButton(view).disabled, true);
  assert.match(view.error.textContent, /e1.*不要重复/);
  assert.deepEqual(calls.map((call) => call.action), ["rename-preview", "rename-preview", "rename"]);
});

test("清除预览有阻止原因或子挂载时不提供提交入口", async (t) => {
  const { manager, views, calls } = fixture(t, () => preview("资料包", { blockedBy: [{ name: "子cap", path: "/资料包/子cap" }], blockedReasons: ["Office会话仍在编辑"] }));
  await manager.open("delete", { name: "资料包" });
  assert.equal(submitButton(views[0]), undefined);
  assert.equal(confirmation(views[0]), undefined);
  assert.ok(find(views[0].fields, (element) => element.textContent?.includes("Office会话仍在编辑")));
  assert.ok(find(views[0].fields, (element) => element.textContent?.includes("/资料包/子cap")));
  assert.deepEqual(calls.map((call) => call.action), ["removal"]);
});

test("清除严格确认完整名称，提交后输入变化也不能重复发送", async (t) => {
  let finish;
  const result = { id: "delete-1", name: "资料包", type: "delete", status: "pending" };
  const { manager, views, calls, pending } = fixture(t, (input) => input.action === "removal" ? preview(input.name) : new Promise((resolve) => { finish = resolve; }));
  await manager.open("delete", { name: "资料包" });
  const view = views[0], input = confirmation(view), submit = submitButton(view);
  for (const value of ["资料", "资料包 ", " 资料包"]) {
    input.value = value;
    await input.dispatch("input");
    await view.form.dispatch("submit");
    assert.equal(submit.disabled, true);
  }
  assert.equal(calls.length, 1);
  input.value = "资料包";
  await input.dispatch("input");
  assert.equal(submit.disabled, false);
  const saving = view.form.dispatch("submit");
  await settled();
  input.value = "资料";
  await input.dispatch("input");
  input.value = "资料包";
  await input.dispatch("input");
  const duplicate = view.form.dispatch("submit");
  assert.equal(submit.disabled, true);
  assert.deepEqual(calls[1], { action: "delete", name: "资料包", token: "资料包-version", mountsToken: "资料包-mounts" });
  assert.equal(calls.length, 2);
  finish(result);
  await Promise.all([saving, duplicate]);
  assert.deepEqual(pending, [result]);
});

test("断开共享关系可保留下级，显示其他入口，只提交当前路径与预览 token，不触碰草稿", async (t) => {
  const drafts = new Map([["资料包\0README.md", { body: "未保存正文", dirty: true }]]);
  const item = { name: "资料包", path: "/主题/资料包" };
  const { manager, views, calls, pending, unlinked } = fixture(t, (input) => input.action === "position"
    ? { path: item.path, token: "position-version", aliases: ["/其他/主题/资料包"], items: [item, { name: "下级", path: item.path + "/下级" }] }
    : input.action === "stat" ? { name: input.name, permissions: { edit: true } } : { path: item.path, removed: true },
  { draftState: () => { throw new Error("断链不应检查或清理实体草稿"); } });
  await manager.open("unlink", item);
  assert.ok(find(views[0].fields, el => el.textContent === "/其他/主题/资料包"));
  assert.ok(find(views[0].fields, el => el.textContent?.includes("所有下级仍挂在此 cap 下")));
  await Promise.all([views[0].form.dispatch("submit"), views[0].form.dispatch("submit")]);
  assert.deepEqual(calls, [{ action: "position", path: item.path }, { action: "stat", name: "主题" },
    { action: "unmount", path: item.path, token: "position-version" }]);
  assert.deepEqual(unlinked, [item]);
  assert.equal(pending.length, 0);
  assert.equal(drafts.get("资料包\0README.md").body, "未保存正文");
});

test("晚到预览不替换后来对话框，晚到提交只回报原cap并保留新对话框", async (t) => {
  let firstPreview, firstDelete;
  const { manager, views, calls, dialog, pending } = fixture(t, (input) => {
    if (input.action === "removal" && input.name === "旧cap") return new Promise((resolve) => { firstPreview = resolve; });
    if (input.action === "delete") return new Promise((resolve) => { firstDelete = resolve; });
    return preview(input.name);
  });
  const oldOpening = manager.open("delete", { name: "旧cap" });
  await manager.open("delete", { name: "当前cap" });
  const current = views[1];
  firstPreview(preview("旧cap"));
  await oldOpening;
  assert.equal(submitButton(views[0]), undefined);
  assert.equal(current.form.isConnected, true);
  confirmation(current).value = "当前cap";
  await confirmation(current).dispatch("input");
  const submitting = current.form.dispatch("submit");
  await settled();
  await manager.open("delete", { name: "后来cap" });
  const result = { id: "current-delete", name: "当前cap", type: "delete", status: "pending" };
  firstDelete(result);
  await submitting;
  assert.deepEqual(pending, [result]);
  assert.equal(dialog.open, true);
  assert.equal(views[2].form.isConnected, true);
  assert.equal(calls.filter((call) => call.action === "delete")[0].name, "当前cap");
});

test("未知清除结果保留事件回执且不重新启用提交", async (t) => {
  const { manager, views, calls, pending } = fixture(t, (input) => input.action === "removal" ? preview(input.name)
    : Response.json({ error: "结果尚未确认", eventId: "uncertain-delete" }, { status: 503 }));
  await manager.open("delete", { name: "资料包" });
  const view = views[0], input = confirmation(view);
  input.value = "资料包";
  await input.dispatch("input");
  await view.form.dispatch("submit");
  assert.match(view.error.textContent, /uncertain-delete/);
  input.value = "资料包";
  await input.dispatch("input");
  await view.form.dispatch("submit");
  assert.equal(submitButton(view).disabled, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(pending, [{ id: "uncertain-delete", name: "资料包", type: "delete", status: "pending" }]);
});

const mounted = { name: "图片", path: "/甲/作品/图片" };
const position = {
  path: mounted.path, token: "current-edge", aliases: ["/乙/作品/图片"],
  items: [mounted, { name: "说明", path: mounted.path + "/说明" }],
};
const target = "/丙/图库";
function mountPreview(input) {
  if (input.action === "ls") return { items: [] };
  if (input.action === "stat") return { name: input.name, permissions: { edit: true } };
  if (input.action === "where") return {
    items: [target, "/丁/图库"].map(path => ({ path, name: "图库" })), total: 2, nextOffset: null,
  };
  if (input.action === "position") return position;
  assert.fail("意外的操作 " + input.action);
}

async function fillParent(view, path) {
  confirmation(view).value = path;
  await confirmation(view).dispatch("input");
  await view.form.dispatch("submit");
}

for (const moving of [false, true]) {
  test((moving ? "移动" : "新增") + "挂载先核对同父全部可见入口，不重复写入，不要求新建权限", async t => {
    setIdentity({ principal: { id: "owner" }, permissions: { create: false } });
    t.after(() => setIdentity(undefined));
    const saved = [], op = moving ? "move" : "mount";
    const item = moving ? mounted : { name: mounted.name };
    const { manager, views, calls } = fixture(t, input => {
      if (input.action !== op) return mountPreview(input);
      return moving ? { path: input.to, moved: 2 } : { name: input.name, path: input.path };
    }, { onMounted: (...args) => saved.push(args) });
    await manager.open(op, item);
    const view = views[0];
    await fillParent(view, target);
    for (const path of ["/丙/图库/图片", "/丁/图库/图片", ...(moving ? [mounted.path, ...position.aliases] : [])])
      assert.ok(find(view.fields, el => el.textContent === path));
    assert.equal(calls.filter(input => input.action === op).length, 0);
    assert.match(submitButton(view).textContent, /确认/);
    await Promise.all([view.form.dispatch("submit"), view.form.dispatch("submit")]);
    assert.deepEqual(calls.filter(input => input.action === op), [moving
      ? { action: "move", path: mounted.path, to: target + "/图片", token: position.token }
      : { action: "mount", name: mounted.name, path: target + "/图片" }]);
    assert.deepEqual(saved, [[item, target + "/图片", moving]]);
  });
}

test("移动不允许同父别名、子树环或换号后沿用预览，改输入必须重读位置", async t => {
  setIdentity({ principal: { id: "owner" } });
  t.after(() => setIdentity(undefined));
  const { manager, views, calls } = fixture(t, mountPreview);
  await manager.open("move", mounted);
  const view = views[0];
  await fillParent(view, "/乙/作品");
  assert.match(view.error.textContent, /同一父节点/);
  await fillParent(view, "/其他/说明");
  assert.match(view.error.textContent, /下级/);
  await fillParent(view, target);
  assert.match(submitButton(view).textContent, /确认/);
  await fillParent(view, "/");
  assert.ok(find(view.fields, el => el.textContent === "/图片"));
  assert.equal(find(view.fields, el => el.textContent === "/丁/图库/图片"), undefined);
  setIdentity({ principal: { id: "someone-else" } });
  await view.form.dispatch("submit");
  assert.match(view.error.textContent, /身份或权限/);
  assert.equal(calls.some(input => input.action === "move"), false);
});

test("源父只读和回执路径不一致时，不能确认断开挂载", async t => {
  let readOnly = true;
  const { manager, views, calls } = fixture(t, input => input.action === "stat" ? { permissions: { edit: !readOnly } }
    : { ...position, path: readOnly ? mounted.path : "/其他/图片" });
  await manager.open("unlink", mounted);
  assert.match(views[0].error.textContent, /父位置只读/);
  assert.equal(submitButton(views[0]), undefined);
  readOnly = false;
  await manager.open("unlink", mounted);
  assert.match(views[1].error.textContent, /当前位置已变化/);
  assert.equal(submitButton(views[1]), undefined);
  assert.equal(calls.some(input => input.action === "unmount"), false);
});

test("移动版本冲突后重新预览，未知回执不能重放", async t => {
  let writes = 0;
  const { manager, views, calls } = fixture(t, input => input.action === "move"
    ? Response.json({ error: "位置已变化" }, { status: ++writes === 1 ? 409 : 502 }) : mountPreview(input));
  await manager.open("move", mounted);
  const view = views[0];
  await fillParent(view, "/");
  await view.form.dispatch("submit");
  assert.match(submitButton(view).textContent, /预览/);
  await view.form.dispatch("submit");
  assert.equal(writes, 1);
  await view.form.dispatch("submit");
  assert.equal(submitButton(view).disabled, true);
  await view.form.dispatch("submit");
  assert.equal(writes, 2);
  assert.equal(calls.filter(input => input.action === "position").length, 2);
});

test("新增挂载拒绝空路径段和只读父，根目录无需额外创建权限", async t => {
  const { manager, views, calls } = fixture(t, input => input.action === "stat"
    ? { name: input.name, permissions: { edit: input.name !== "只读" } } : mountPreview(input));
  await manager.open("mount", { name: "来源" });
  const view = views[0];
  for (const path of ["//", "/甲//乙", "/甲/../乙"]) {
    await fillParent(view, path);
    assert.match(view.error.textContent, /目标路径/);
  }
  assert.equal(calls.length, 0);
  await fillParent(view, "/只读");
  assert.match(view.error.textContent, /父位置只读/);
  await fillParent(view, "/");
  assert.equal(view.error.textContent, "");
  assert.equal(submitButton(view).textContent, "确认新增挂载");
  assert.deepEqual(calls.map(input => input.action), ["ls", "stat", "stat"]);
});
