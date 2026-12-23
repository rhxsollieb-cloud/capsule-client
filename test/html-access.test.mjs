import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { ApiClient } from "../src/api/client.mjs";
import { createUiApplication } from "../src/ui/application.mjs";
import { action, initialize } from "../web/api.mjs";
import { attachHtmlAccess } from "../web/html-access.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const preview = { id: "a".repeat(64), source: "数据页", entry: "index.html", draft: false, commit: "c" };
const target = "数据库";
const query = { sql: "SELECT value FROM counters WHERE id = ?", parameters: [1] };
const statements = [{ sql: "UPDATE counters SET value = value + ? WHERE id = ?", parameters: [2, 1] }];

function connect(t, deps, info = preview) {
  const frame = { isConnected: true, contentWindow: {} };
  const host = new EventTarget();
  const send = (data, ports, extra = {}) => host.dispatchEvent(Object.assign(new Event("message"), {
    data: structuredClone(data), ports, source: frame.contentWindow, origin: "null", ...extra,
  }));
  const stop = attachHtmlAccess(frame, info, { host, ...deps });
  t.after(stop);
  const call = (operation, options = {}, name = target) => new Promise(resolve => {
    send({ type: "capsule:html:request", version: 1, id: info.id, name, operation, options },
      [{ postMessage: resolve, close() {} }]);
  });
  return { call, send, stop };
}

test("仅接收当前沙箱和预览的单次端口请求，拒绝任意工作台操作与参数替换", async t => {
  const calls = [];
  const { call, send, stop } = connect(t, {
    request: async op => { calls.push(op); }, confirm: async () => false,
  });
  const msg = { type: "capsule:html:request", version: 1, id: preview.id, name: target, operation: "query", options: query };
  const ports = [{ postMessage: () => calls.push("reply"), close() {} }];
  send(msg, ports, { source: {} });
  send(msg, ports, { origin: "https://example.org" });
  send({ ...msg, id: "old" }, ports);
  send({ ...msg, version: 2 }, ports);
  send(msg, []);
  for (const [op, input] of [["delete", {}], ["query", { ...query, action: "delete" }], ["read", { name: "其他目标" }],
    ["write", { token: "t", statements: [{ sql: "DROP TABLE t" }] }], ["write", { token: "t", statements, body: "abc" }]])
    assert.equal((await call(op, input)).error.status, 400);
  assert.deepEqual(calls, []);
  assert.equal((await call("write", { token: "guess", statements })).error.status, 409);
  assert.equal((await call("query", query)).error.code, "HTML_ACCESS_DENIED");
  assert.equal((await call("read")).error.status, 403);
  stop();
  send(msg, ports);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["html-check"]);
});

test("关闭或切换身份后，尚待确认的写入不会申请占用或提交", async t => {
  for (const switchSession of [true, false]) {
    let current = true;
    const calls = [];
    const { call, stop } = connect(t, {
      sameSession: () => current,
      request: async op => {
        calls.push(op);
        return { kind: "database", name: target, permissions: { read: true, edit: true }, token: "v1" };
      },
      confirm: async ({ operation }) => {
        if (operation === "write") {
          if (switchSession) current = false;
          else stop();
        }
        return true;
      },
      lease: async () => calls.push("lease"),
    });
    await call("query", query);
    assert.equal((await call("write", { token: "v1", statements })).error.status, 403);
    assert.ok(!calls.includes("lease") && !calls.includes("write"));
  }
});

test("不泄露额外字段和底层错误。结果不明保留事件号，旧基线不能重放", async t => {
  const writes = [], reports = [];
  const { call } = connect(t, {
    request: async (op, values, opts) => {
      if (op !== "write") return { name: target, kind: "database", token: "v", permissions: { edit: true, read: true }, secret: "sensitive" };
      writes.push(opts.lease);
      throw Object.assign(new Error("sensitive"), { status: 503, eventId: "evt", uncertain: true });
    },
    confirm: async () => true, lease: (_name, _scope, cb) => cb("proof"), report: report => reports.push(report),
  });
  const data = await call("query", query);
  assert.ok(!("secret" in data.value) && !("permissions" in data.value));
  const failed = await call("write", { statements, token: "v" });
  assert.equal(failed.error.uncertain, true);
  assert.equal(failed.error.eventId, "evt");
  assert.ok(!JSON.stringify([data, failed, reports]).includes("sensitive"));
  assert.equal(reports[0].eventId, "evt");
  assert.equal((await call("write", { statements, token: "v" })).error.status, 409);
  assert.deepEqual(writes, ["proof"]);
});

test("从预览脚本经真实端口和工作台读跨库文档、媒体，按用户确认和查询版本写入 SQLite", { skip: missingServer }, async t => {
  const token = "preview-integration-only";
  const { clientHome, application } = await serverFixture(t, { token });
  const config = { home: clientHome, serverUrl: application.url, token };
  const api = new ApiClient(config);
  const ui = createUiApplication({ config, api, port: 0 });
  await ui.start();
  t.after(() => ui.close());
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => String(url).startsWith("/ui/")
    ? nativeFetch(ui.url + url, { ...init, headers: { Origin: ui.url, ...init?.headers } })
    : nativeFetch(url, init));
  const session = await initialize();
  const create = input => api.json("/api/capsules", "POST", input);
  const save = (cap, fields) => api.json(api.path(cap.name, "write"), "POST", { token: cap.token, ...fields });
  const source = await create({ kind: "html", name: preview.source, body: '<script src="./__capsule__/sdk.js"></script>' });
  const db = await create({ kind: "database", name: target });
  await save(db, { statements: [{ sql: "CREATE TABLE counters (id INTEGER PRIMARY KEY, value INTEGER)" },
    { sql: "INSERT INTO counters VALUES(1, 5)" }] });
  const doc = await create({ kind: "markdown", name: "说明", body: "一\n二" });
  const bytes = Buffer.from([137, 80, 78, 71]);
  await api.response(api.path(doc.name, "content", { entry: "assets/item.png" }), {
    method: "PUT", headers: { "If-Match": doc.token, "Content-Type": "application/octet-stream" }, body: bytes,
  }).then(response => response.json());
  const info = await action("html-open", { name: source.name, entry: preview.entry, token: source.token });
  const prompts = [], reports = [];
  let allowWrite = false;
  const { send } = connect(t, {
    confirm: async args => { prompts.push(args); return args.operation !== "write" || allowWrite; },
    report: outcome => reports.push(outcome),
  }, { ...preview, id: info.id, commit: source.commit });
  const script = await (await fetch(new URL("./__capsule__/sdk.js", info.url))).text();
  const window = { location: new URL(info.url), parent: { postMessage: (data, _origin, ports) => send(data, ports) } };
  runInNewContext(script, { window, setTimeout, clearTimeout, MessageChannel, Blob, URL });
  const sdk = window.capsule;
  const page = await sdk.read(doc.name, { limit: 1 });
  assert.equal(page.lines.nextLine, 2);
  assert.equal((await sdk.read(doc.name, { from: 2 })).body, "二");
  assert.equal((await sdk.entries(doc.name, { directory: "assets" })).items[0].path, "assets/item.png");
  const url = await sdk.media(doc.name, "assets/item.png");
  assert.ok(url.startsWith("blob:"));
  try { assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), bytes); } finally { URL.revokeObjectURL(url); }
  const first = await sdk.query(target, query);
  assert.equal(first.items[0].value, 5);
  assert.deepEqual(prompts.map(p => p.target), [doc.name, target]);
  await assert.rejects(sdk.write(target, { token: first.token, statements }), { status: 403 });
  assert.equal((await sdk.query(target, query)).items[0].value, 5);
  allowWrite = true;
  const written = await sdk.write(target, { token: first.token, statements });
  assert.equal(written.results[0].changes, 1);
  assert.ok(written.eventId && written.token !== first.token);
  assert.equal(reports[0].eventId, written.eventId);
  assert.equal((await sdk.query(target, query)).items[0].value, 7);
  assert.deepEqual(prompts.at(-1).statements, statements);
  assert.equal(prompts.filter(p => p.operation === "write").length, 2);
  assert.ok(!JSON.stringify([written, page, first, reports]).includes(session.csrfToken));
  const broken = [...statements, { sql: "UPDATE missing_table SET value=0" }];
  const rejected = await sdk.write(target, { token: written.token, statements: broken }).catch(error => error);
  assert.ok(rejected.eventId && rejected.status >= 400);
  assert.equal(reports.at(-1).eventId, rejected.eventId);
  assert.equal((await sdk.query(target, query)).items[0].value, 7);
  await save(written, { statements });
  await assert.rejects(sdk.write(target, { token: written.token, statements }), { status: 409 });
  assert.equal((await sdk.query(target, query)).items[0].value, 9);
  assert.equal(prompts.at(-1).operation, "query");
  await save(source, { body: "页面已更新" });
  await assert.rejects(sdk.read(doc.name), { status: 409 });
});
