import test from "node:test";
import assert from "node:assert/strict";
import { connectSkillCapsules } from "../web/skill-capsule-channel.mjs";

const origin = "http://127.0.0.1:12345";
const protocol = "capsule:internal:";

function fixture(t, src = origin + "/page") {
  const host = new EventTarget(), frame = new EventTarget();
  const messages = [], declarations = [], declaredOptions = [], drops = [];
  let refreshes = 0;
  Object.assign(frame, {
    src,
    contentWindow: { postMessage: (data, target) => messages.push({ data, target }) },
    ownerDocument: { defaultView: host },
  });
  const channel = connectSkillCapsules(frame, {
    onDeclare: (available, options) => {
      declarations.push(available);
      if (available) declaredOptions.push(options);
    },
    onRefresh: () => { refreshes++; },
    onDrop: (ticket, target) => drops.push({ ticket, target }),
  });
  t.after(() => channel.close());
  return {
    frame, channel, messages, declarations, declaredOptions, drops,
    refreshes: () => refreshes,
    load: () => frame.dispatchEvent(new Event("load")),
    receive(type, fields = {}, sender = {}) {
      host.dispatchEvent(Object.assign(new Event("message"), {
        origin, source: frame.contentWindow, data: { type: protocol + type, ...fields }, ...sender,
      }));
    },
  };
}

test("仅连接已加载的回环 iframe，通过该来源交换文件和通知", async (t) => {
  const { channel, messages, declarations, drops, refreshes, load, receive } = fixture(t);
  receive("declare", { version: 1 });
  await assert.rejects(channel.request("ls", { path: "/" }), /暂未提供/);
  load();
  assert.deepEqual(messages, [{ data: { type: protocol + "connect", version: 1, supportsLocateOnly: true }, target: origin }]);
  receive("declare", { version: 1 }, { origin: "http://localhost:12345" });
  receive("declare", { version: 1 }, { source: {} });
  receive("declare", { version: 2 });
  assert.deepEqual(declarations, []);

  receive("declare", { version: 1 });
  receive("declare", { version: 1 });
  assert.deepEqual(declarations, [true]);
  const file = new File(["asset"], "local.png", { type: "image/png" });
  const incoming = channel.request("import", { file });
  const { data, target } = messages.at(-1);
  assert.equal(target, origin);
  assert.deepEqual(data, { type: protocol + "request", id: data.id, method: "import", params: { file } });
  assert.equal(data.params.file, file);
  const copied = new Blob(["copied"], { type: "image/png" });
  receive("response", { id: data.id, result: { file: copied } }, { source: {} });
  receive("response", { id: data.id, result: { file } }, { origin: "http://localhost:12345" });
  receive("response", { id: data.id, result: { file: copied } });
  assert.equal((await incoming).file, copied);

  receive("refresh", {}, { source: {} });
  receive("drop", { ticket: "ignored", target: "/" }, { origin: "http://localhost:12345" });
  receive("refresh");
  receive("drop", { ticket: "opaque", target: { path: "/项目" } });
  assert.equal(refreshes(), 1);
  assert.deepEqual(drops, [{ ticket: "opaque", target: { path: "/项目" } }]);
});

test("视图图标只转发工作台已有预设，未知图标保留分类默认样式", (t) => {
  const { declaredOptions, load, receive } = fixture(t);
  load();
  receive("declare", { version: 1, methods: ["ls", "list"], views: [
    { kind: "project", label: "工程", icon: "canvas" },
    { kind: "entity", label: "实体", icon: "layers" },
    { kind: "picture", label: "图片", icon: "image" },
    { kind: "template", label: "模板", icon: "code" },
    { kind: "custom", label: "自定义", icon: "constructor" },
    { kind: "preview", label: "预览", icon: "<svg/>" },
    { kind: "file", label: "文件" },
  ] });
  assert.deepEqual(declaredOptions, [{ methods: ["ls", "list"], views: [
    { kind: "project", label: "工程", icon: "canvas" },
    { kind: "entity", label: "实体", icon: "layers" },
    { kind: "picture", label: "图片", icon: "image" },
    { kind: "template", label: "模板", icon: "code" },
    { kind: "custom", label: "自定义" },
    { kind: "preview", label: "预览" },
    { kind: "file", label: "文件" },
  ] }]);
});

test("重载或关闭会撤销声明和等待，迟到的旧回复不会完成新操作", async (t) => {
  const { frame, channel, messages, declarations, load, receive } = fixture(t);
  load();
  receive("declare", { version: 1 });
  const before = channel.request("copy", {});
  const first = messages.at(-1).data.id;
  const reset = assert.rejects(before, /重新载入/);
  frame.src = "http://localhost:12346/page";
  load();
  await reset;
  assert.deepEqual(declarations, [true, false]);
  const nextOrigin = "http://localhost:12346";
  assert.equal(messages.at(-1).target, nextOrigin);
  receive("declare", { version: 1 });
  await assert.rejects(channel.request("ls", {}), /暂未提供/);
  receive("declare", { version: 1 }, { origin: nextOrigin });
  const after = channel.request("ls", {});
  const second = messages.at(-1).data.id;
  assert.notEqual(first, second);
  receive("response", { id: first, result: "outdated" }, { origin: nextOrigin });
  receive("response", { id: second, result: "current" }, { origin: nextOrigin });
  assert.equal(await after, "current");

  const pending = assert.rejects(channel.request("move", {}), /页面已关闭/);
  channel.close();
  await pending;
  const length = messages.length;
  load();
  receive("declare", { version: 1 }, { origin: nextOrigin });
  assert.equal(messages.length, length);
  assert.deepEqual(declarations, [true, false, true, false]);
});

test("处理业务错误和超时，超时操作只发送一次", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { channel, messages, load, receive } = fixture(t);
  load();
  receive("declare", { version: 1 });
  const rejected = channel.request("write", {});
  receive("response", { id: messages.at(-1).data.id, error: "版本冲突" });
  await assert.rejects(rejected, /版本冲突/);
  const before = messages.length;
  const timeout = assert.rejects(channel.request("write", {}), /超时.*核对/);
  t.mock.timers.tick(30_000);
  await timeout;
  assert.equal(messages.length, before + 1);
});

test("远程或无显式端口的 iframe 不能建立通道", async (t) => {
  for (const src of ["http://example.com:1234/page", "http://localhost/page", "http://admin@127.0.0.1:12345/page"]) {
    const { channel, messages, load } = fixture(t, src);
    load();
    assert.deepEqual(messages, []);
    await assert.rejects(channel.request("ls", {}), /暂未提供/);
  }
});
