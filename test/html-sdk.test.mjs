import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../src/ui/html-sdk.js", import.meta.url), "utf8");
const id = "a".repeat(64);

function sandbox(pathname = "/" + id + "/pages/chart.html") {
  const calls = [], timers = new Set(), blobs = [];
  class MessageChannel {
    port1 = { close() { this.closed = true; } };
    port2 = {
      postMessage: data => this.port1.onmessage({ data }),
      close() { this.closed = true; },
    };
    constructor() { calls.push(this); }
  }
  const window = {
    location: { pathname },
    parent: {
      postMessage(data, target, ports) {
        const call = calls.at(-1);
        assert.equal(target, "*");
        assert.equal(ports.length, 1);
        assert.equal(ports[0], call.port2);
        call.payload = structuredClone(data);
      },
    },
  };
  runInNewContext(source, {
    window, MessageChannel, Blob, URL: { createObjectURL: blob => "blob:test-" + blobs.push(blob) },
    setTimeout(callback, delay) { assert.ok(delay > 0); timers.add(callback); return callback; },
    clearTimeout(timer) { timers.delete(timer); },
  });
  return { sdk: window.capsule, calls, timers, blobs };
}

test("HTML SDK 使用预览 ID 和独立端口，并发请求可逆序回执", async () => {
  const { sdk, calls, timers } = sandbox();
  const query = { sql: "SELECT * FROM t WHERE id=?", parameters: [1], limit: 20, offset: 2 };
  const write = { token: "previous", statements: [{ sql: "DELETE FROM t WHERE id=?", parameters: [1] }] };
  const entries = { directory: "assets", limit: 5 };
  const result = Promise.all([sdk.read("说明"), sdk.entries("目录", entries), sdk.query("表", query), sdk.write("表", write)]);
  const expected = [["read", "说明", {}], ["entries", "目录", entries], ["query", "表", query], ["write", "表", write]];
  assert.equal(calls.length, expected.length);
  for (const [i, [operation, name, options]] of expected.entries()) {
    assert.deepEqual(calls[i].payload, { type: "capsule:html:request", version: 1, id, operation, name, options });
  }
  for (const call of calls.toReversed()) call.port2.postMessage({ ok: true, value: call.payload.operation });
  assert.deepEqual(await result, ["read", "entries", "query", "write"]);
  assert.ok(calls.every(call => call.port1.closed));
  assert.equal(timers.size, 0);
});

test("HTML SDK 仅将媒体 Blob 转为本页面的对象 URL，单文件请求省略 entry", async () => {
  const { sdk, calls, blobs } = sandbox();
  const first = sdk.media("素材", "assets/图.png");
  assert.equal(calls[0].payload.operation, "media");
  assert.deepEqual(calls[0].payload.options, { entry: "assets/图.png" });
  const value = new Blob(["preview"], { type: "image/png" });
  calls[0].port2.postMessage({ ok: true, value });
  assert.equal(await first, "blob:test-1");
  assert.equal(blobs[0], value);
  const second = sdk.media("图.png");
  assert.deepEqual(calls[1].payload.options, {});
  calls[1].port2.postMessage({ ok: true, value: "unexpected" });
  await assert.rejects(second, /媒体原件/);
  assert.equal(blobs.length, 1);
});

test("HTML SDK 保留写入错误和事件号，超时及无效响应不会重放写入", async () => {
  const { sdk, calls, timers } = sandbox();
  const rejected = sdk.write("数据库", {});
  calls[0].port2.postMessage({ ok: false, error: {
    message: "需核对事件", code: "PENDING", status: 503, eventId: "evt", uncertain: true,
  } });
  await assert.rejects(rejected, { message: "需核对事件", code: "PENDING", status: 503, eventId: "evt", uncertain: true });
  const timedOut = sdk.write("数据库", {});
  for (const timeout of timers) timeout();
  await assert.rejects(timedOut, { message: /结果未知.*不要自动重试/, code: "HTML_SDK_TIMEOUT", uncertain: true });
  const invalid = sdk.write("数据库", {});
  calls[2].port1.onmessageerror();
  await assert.rejects(invalid, { code: "HTML_SDK_INVALID_RESPONSE", uncertain: true });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.port1.closed));
  assert.equal(timers.size, 0);
});

test("HTML SDK 在预览外拒绝调用，消息发送失败释放未移交的端口", async () => {
  const invalid = sandbox("/index.html");
  await assert.rejects(invalid.sdk.read("说明"), /工作台/);
  assert.equal(invalid.calls.length, 0);
  const { sdk, calls, timers } = sandbox();
  await assert.rejects(sdk.read("说明", { unsafe: () => {} }), { name: "DataCloneError" });
  assert.ok(calls[0].port1.closed && calls[0].port2.closed);
  assert.equal(timers.size, 0);
});
