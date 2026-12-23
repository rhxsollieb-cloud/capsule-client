import test from "node:test";
import assert from "node:assert/strict";
import { Dialogs } from "../web/dialogs.mjs";
import { setIdentity } from "../web/permissions.mjs";

const name = "副本.png";
const file = new File(["fixture"], name, { type: "image/png" });
const record = { name, kind: "image", token: "created-token" };

function element(tag) {
  return {
    tag, children: [], listeners: new Map(), attributes: {},
    isConnected: true, classList: { toggle() {} },
    append(...values) { this.children.push(...values); },
    replaceChildren(...values) { this.children = values; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(type, handler) { this.listeners.set(type, [...(this.listeners.get(type) || []), handler]); },
    removeEventListener(type, handler) { this.listeners.set(type, (this.listeners.get(type) || []).filter((entry) => entry !== handler)); },
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...((selector === child.tag || selector === "button[type=button]" && child.tag === "button" && child.type === "button") ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    },
    async emit(type) { await Promise.all((this.listeners.get(type) || []).map((fn) => fn({ preventDefault() {} }))); },
    showModal() { this.open = true; },
    close() { this.open = false; void this.emit("close"); },
  };
}

function dialogFixture(t, respond) {
  const previous = globalThis.document;
  const dialog = element("dialog");
  globalThis.document = { createElement: element, getElementById: () => dialog };
  setIdentity({ principal: { id: "employee" }, permissions: { create: true } });
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; setIdentity(undefined); });
  const calls = [], published = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    let input;
    if (url.startsWith("/ui/upload?")) {
      input = { action: "upload", file: options.body, token: options.headers["If-Match"],
        entry: new URL(url, "http://localhost").searchParams.get("entry"), lease: options.headers["X-Capsule-Lease"] };
    } else input = JSON.parse(options.body);
    calls.push(input.action);
    if (input.action === "lease-acquire")
      return Response.json({ lease: { id: input.id, scope: "content", owner: { name: "测试用户" }, token: "lease-test", expiresAt: new Date(Date.now() + 20000).toISOString() }, ttlSeconds: 20 });
    if (input.action === "lease-release") return Response.json({});
    const result = await respond(input);
    return result instanceof Response ? result : Response.json(result);
  });
  const dialogs = new Dialogs({ onError: assert.fail, onCreated: (...args) => published.push(args) });
  return { dialogs, dialog, calls, published };
}

function fixture(t, respond, parentPath = null) {
  const { dialogs, dialog, calls, published } = dialogFixture(t, respond);
  dialogs.publishCopy({ parentPath, name, kind: "image", description: "来自本机", file, onPublished: dialogs.onCreated });
  const [form] = dialog.querySelectorAll("form");
  const [nameInput, category, parent] = form.querySelectorAll("input");
  const submit = form.querySelectorAll("button").find(({ type }) => type === "submit");
  return { dialog, form, nameInput, category, parent, submit, calls, published };
}

test("新建 HTML 保留用户选择的类型，原文件作为 index.html 上传，追加资源不会覆盖首页", async (t) => {
  const html = new File(["<h1>演示</h1>"], "课程.html", { type: "text/html" });
  const created = { name: html.name, kind: "html", token: "created" };
  const saved = { ...created, token: "saved" };
  const { dialog, dialogs, published, calls } = dialogFixture(t, (input) => {
    if (input.action === "create") {
      assert.equal(input.kind, "html");
      assert.equal(input.name, html.name);
      return created;
    }
    if (input.action === "upload") {
      assert.equal(input.file, html);
      assert.equal(input.token, created.token);
      assert.equal(input.entry, "index.html");
      assert.equal(input.lease, "lease-test");
      return saved;
    }
    if (input.action === "mount") return { name: input.name, path: input.path };
    assert.fail(input.action);
  });
  dialogs.create();
  const [form] = dialog.querySelectorAll("form");
  const [category] = form.querySelectorAll("select");
  assert.ok(category.children.some((option) => option.value === "html"));
  category.value = "html";
  await category.emit("change");
  const original = form.querySelectorAll("input").find((item) => item.type === "file");
  original.files = [html];
  await original.emit("change");
  await form.emit("submit");
  assert.deepEqual(calls, ["create", "lease-acquire", "upload", "lease-release", "mount"]);
  assert.deepEqual(published, [[saved, "/" + html.name]]);

  dialogs.upload(saved, "index.html", assert.fail);
  const [asset, path] = dialog.querySelectorAll("input");
  asset.files = [new File(["body {}"], "theme.css")];
  await asset.emit("change");
  assert.equal(path.value, "theme.css");
  path.value = "styles/main.css";
  await asset.emit("change");
  assert.equal(path.value, "styles/main.css");
  dialog.close();
});

test("发布副本锁定来源类别和原件，未挂载目标明确选择，取消无写入", async (t) => {
  const { dialog, form, category, parent, calls } = fixture(t, () => assert.fail());
  assert.equal(dialog.querySelectorAll("h2")[0].textContent, "发布副本");
  assert.equal(category.readOnly, true);
  assert.equal(category.value, "图片");
  assert.equal(parent.value, "");
  await form.emit("submit");
  assert.deepEqual(calls, []);
  assert.equal(dialog.open, true);
  await form.querySelectorAll("button").find(({ textContent }) => textContent === "取消").emit("click");
  assert.equal(dialog.open, false);
  assert.deepEqual(calls, []);
});

test("上传和挂载失败分别恢复，创建只提交一次且上传保留原始 File", async (t) => {
  let uploads = 0, mounts = 0;
  const { dialog, form, nameInput, parent, submit, calls, published } = fixture(t, (input) => {
    if (input.action === "ls") { assert.equal(input.path, "/作品"); return { items: [] }; }
    if (input.action === "create") return record;
    if (input.action === "stat") return input.name === "作品" ? { permissions: { edit: true } }
      : { ...record, token: uploads >= 2 ? "uploaded-token" : record.token };
    if (input.action === "upload") {
      assert.equal(input.file, file);
      assert.equal(input.token, record.token);
      if (++uploads === 1) return Response.json({ error: "上传失败" }, { status: 413 });
      return { ...record, token: "uploaded-token" };
    }
    if (input.action === "mount") {
      if (++mounts === 1) return Response.json({ error: "挂载冲突" }, { status: 409 });
      assert.deepEqual(input, { action: "mount", name, path: "/作品/副本.png" });
      return { name, path: input.path };
    }
    throw new Error(input.action);
  });
  parent.value = "/ 作品 /";
  await form.emit("submit");
  assert.equal(dialog.open, true);
  assert.equal(nameInput.disabled, true);
  assert.equal(submit.textContent, "继续上传原件");
  await form.emit("submit");
  assert.equal(submit.textContent, "继续挂载");
  assert.equal(dialog.open, true);
  await form.emit("submit");
  assert.equal(dialog.open, false);
  assert.equal(calls.filter((action) => action === "create").length, 1);
  assert.equal(uploads, 2);
  assert.equal(mounts, 2);
  assert.deepEqual(published, [[{ ...record, token: "uploaded-token" }, "/作品/副本.png"]]);
});

test("创建响应未确认时只核对同名条目，避免误用或重复创建", async (t) => {
  const { dialog, form, submit, calls } = fixture(t, ({ action }) => {
    if (action === "create") throw new TypeError("连接中断");
    if (action === "stat") return record;
    assert.fail(action);
  }, "/");
  await form.emit("submit");
  assert.equal(submit.textContent, "核对创建结果");
  await form.emit("submit");
  assert.deepEqual(calls, ["create", "stat"]);
  assert.equal(dialog.open, true);
});

test("只读父位置会在创建前被拒绝，保留副本表单供更改路径", async (t) => {
  const { dialog, form, calls } = fixture(t, (input) => {
    if (input.action === "ls") return { items: [] };
    if (input.action === "stat") return { name: "只读位置", permissions: { read: true, edit: false } };
    assert.fail(input.action);
  }, "/只读位置");
  await form.emit("submit");
  assert.deepEqual(calls, ["ls", "stat"]);
  assert.equal(dialog.open, true);
  assert.match(form.querySelectorAll("p").find((element) => element.className?.includes("dialog-error")).textContent, /父位置只读/u);
});

test("挂载响应未确认时核对已发布位置，无需重新挂载或上传", async (t) => {
  const uploaded = { ...record, token: "uploaded-token" };
  const { dialog, form, submit, calls, published } = fixture(t, (input) => {
    if (input.action === "create") return record;
    if (input.action === "upload" || input.action === "stat") return uploaded;
    if (input.action === "mount") throw new TypeError("已写入，但连接中断");
    if (input.action === "position") return { path: "/副本.png", items: [{ name, path: "/副本.png" }] };
    assert.fail(input.action);
  }, "/");
  await form.emit("submit");
  assert.equal(submit.textContent, "核对挂载结果");
  await form.emit("submit");
  assert.equal(dialog.open, false);
  assert.deepEqual(calls.filter((action) => !action.startsWith("lease-")), ["create", "upload", "mount", "stat", "position"]);
  assert.deepEqual(published, [[uploaded, "/副本.png"]]);
});

test("登录身份变化后不能提交旧身份准备的副本", async (t) => {
  const { dialog, form, calls } = fixture(t, () => assert.fail(), "/");
  setIdentity({ principal: { id: "changed" }, permissions: { create: true } });
  await form.emit("submit");
  assert.deepEqual(calls, []);
  assert.equal(dialog.open, true);
  assert.match(form.querySelectorAll("p").find((item) => item.className?.includes("dialog-error")).textContent, /身份或权限已变化/u);
});
