import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUiApplication } from "../src/ui/application.mjs";
import { clientNotices } from "../src/system/client-notices.mjs";
import { parseArguments } from "../src/commands/arguments.mjs";
import { supportsScope } from "../src/commands/scope.mjs";
import { commandDefinition } from "../src/commands/catalog.mjs";
import { subscribeUpdates } from "../web/client-updates.mjs";

const old = "a".repeat(40), latest = "b".repeat(40);
const installed = async () => ({ current: old, channel: "git" });
const tick = () => new Promise(resolve => setImmediate(resolve));

test("CLI 和工作台只读版本，不发送本机提交，不接受远程命令及下载链接", async () => {
  const paths = [];
  const api = { json: async path => { paths.push(path); return { latest, url: "private", command: "ignored" }; } };
  const read = clientNotices({ installed, automatic: true });
  const result = await read(api);
  assert.deepEqual(result, { latest, current: old, channel: "git", automatic: true, state: "available" });
  const { values } = parseArguments(["client-updates", "--after", latest]);
  await read(api, values);
  assert.deepEqual(paths, ["/api/client-updates", "/api/client-updates?after=" + latest]);
  assert.equal(supportsScope(commandDefinition("client-updates")), false);
  await assert.rejects(read(api, { after: "../" }), /版本标识/);
  await assert.rejects(read({ json: async () => ({ latest: "https://example.invalid" }) }), /版本标识/);
  const off = clientNotices({ installed, automatic: false });
  assert.deepEqual(await off(null), { state: "disabled" });
  assert.equal((await off(api, { manual: true })).automatic, false);
});

test("在线通知按版本去重，断线后退避，重连保留游标，停止取消在途请求", async () => {
  const seen = [], jobs = [], cursors = [];
  const input = [old, old, new Error("offline"), latest];
  let signal;
  const stop = subscribeUpdates(state => seen.push(state.latest), {
    read: async options => {
      cursors.push(options.after);
      signal = options.signal;
      const item = input.shift();
      if (item instanceof Error) throw item;
      if (!item) return new Promise(() => {});
      return { latest: item };
    },
    schedule: (run, delay) => jobs.push({ run, delay }), cancel() {},
  });
  await tick();
  for (let i = 0; i < 3; i++) {
    if (i === 2) assert.equal(jobs[0].delay, 2000);
    await jobs.shift().run();
  }
  jobs.shift().run();
  stop();
  assert.deepEqual(cursors, [undefined, old, old, old, latest]);
  assert.deepEqual(seen, [old, latest]);
  assert.equal(signal.aborted, true);
});

test("本机版本入口需要会话，关闭时中断订阅，不等待长连接到期", async t => {
  const home = await mkdtemp(join(tmpdir(), "client-feed-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const ready = Promise.withResolvers();
  const mock = { redact: value => value, json: async (path, method, body, headers, { signal }) => {
    if (!path.includes("?")) return { latest };
    ready.resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("closed")), { once: true }));
  } };
  const app = createUiApplication({ port: 0, api: mock, config: { home, serverUrl: "http://127.0.0.1:5184" },
    notices: clientNotices({ installed, automatic: true }), skills: {} });
  await app.start();
  t.after(() => app.close());
  const base = app.url + "/ui/client-updates";
  const { csrfToken } = await (await fetch(app.url + "/ui/session")).json();
  const headers = { "X-Capsule-Session": csrfToken };
  assert.equal((await fetch(base)).status, 403);
  assert.equal((await (await fetch(base, { headers })).json()).latest, latest);
  const pending = fetch(base + "?after=" + latest, { headers });
  await ready.promise;
  await app.close();
  assert.ok(!(await pending).ok);
});
