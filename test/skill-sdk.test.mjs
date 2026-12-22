import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createSkillReader } from "../src/skills/remote.mjs";

const scope = "Print Seed", name = "work", entry = "assets/catalog.json";
const scopeHeader = "x-capsule-scope-incarnation";
const outerPath = "/api/capsules/work/content?entry=assets%2Fcatalog.json";
const innerPath = "/api/scopes/Print%20Seed" + outerPath.slice(4);

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "skill-sdk-"));
  const incarnation = randomUUID();
  const bytes = Buffer.from("shared content");
  const etag = '"' + createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex") + '"';
  const requests = [];
  const state = { token: "v1", allowed: true, oversized: false, transferred: 0 };
  const server = createServer((req, res) => {
    const auth = req.headers.authorization, condition = req.headers["if-none-match"];
    requests.push({ url: req.url, auth, condition, incarnation: req.headers[scopeHeader] });
    if (auth !== (state.local ? undefined : "Bearer alice") || !state.allowed) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: "FORBIDDEN" }));
      return;
    }
    if (req.url === innerPath.split("/content?")[0]) {
      res.setHeader(scopeHeader, incarnation);
      res.end(JSON.stringify({ name, token: state.token, kind: "files" }));
      return;
    }
    if (req.url === innerPath) res.setHeader(scopeHeader, incarnation);
    res.setHeader("X-Capsule-Token", state.token);
    res.setHeader("X-Capsule-Commit", "commit-" + state.token);
    if (state.oversized) {
      res.writeHead(200, { "Content-Length": 16 * 1024 * 1024 + 1 });
      res.flushHeaders();
      return; // The reader must cancel on headers, before waiting for a body.
    }
    res.setHeader("ETag", etag);
    if (condition === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
    state.transferred += bytes.length;
    res.setHeader("Content-Length", bytes.length);
    res.end(bytes);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(home, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const env = {
    CAPSULE_SERVER_URL: "http://127.0.0.1:" + server.address().port,
    CAPSULE_CLIENT_HOME: home, CAPSULE_CONFIG_HOME: home,
    CAPSULE_TOKEN: "alice", CAPSULE_SCOPE_INCARNATION: incarnation,
  };
  return { env, requests, bytes, etag, state, incarnation, read: createSkillReader(env) };
}

test("SDK 同身份三路并发共享一次传输，各自持有独立 Buffer，CLI 导出跨进程重验 304", async t => {
  const { read, env, requests, bytes, etag, state } = await fixture(t);
  const results = await Promise.all(Array.from({ length: 3 }, () => read(name, entry)));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, outerPath);
  assert.equal(requests[0].incarnation, undefined);
  for (const item of results) {
    assert.equal(item.cached, true);
    assert.equal(item.cacheHit, false);
    assert.deepEqual(item.bytes, bytes);
  }
  results[0].bytes.fill(0);
  assert.deepEqual(results[1].bytes, bytes);
  results[1].bytes.fill(0);
  assert.deepEqual(results[2].bytes, bytes);
  state.token = "v2";
  const code = [
    "import { readSkillContent } from " + JSON.stringify(new URL("../src/cli.mjs", import.meta.url).href),
    'const value = await readSkillContent("work", "assets/catalog.json")',
    "console.log(JSON.stringify([value.cacheHit, value.token, value.commit, value.bytes.toString()]))",
  ].join("\n");
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code],
    { env: { ...process.env, ...env }, windowsHide: true });
  assert.deepEqual(JSON.parse(stdout), [true, "v2", "commit-v2", bytes.toString()]);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].condition, etag);
  assert.equal(state.transferred, bytes.length);
});

test("SDK 内部库与外层隔离，拒绝跨认证合并、撤权和 304 旧版本", async t => {
  const { read, env, requests, state, etag, incarnation } = await fixture(t);
  await read(name, entry);
  const allowed = read(name, entry, { scope });
  env.CAPSULE_TOKEN = "bob";
  const denied = read(name, entry, { scope });
  const [value] = await Promise.all([allowed, assert.rejects(denied, { status: 403, code: "FORBIDDEN" })]);
  assert.equal(value.cacheHit, false);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests.slice(1).map(r => r.auth).sort(), ["Bearer alice", "Bearer bob"]);
  assert.equal(requests.slice(1).find(r => r.auth === "Bearer alice").condition, undefined);
  env.CAPSULE_TOKEN = "alice";
  state.token = "v2";
  const [current] = await Promise.all([
    read(name, entry, { scope, expectedToken: "v2" }),
    assert.rejects(read(name, entry, { scope, expectedToken: "v1" }), { code: "CONTENT_VERSION_CHANGED" }),
  ]);
  assert.equal(current.cacheHit, true);
  assert.equal(current.token, "v2");
  assert.equal(requests.length, 5);
  assert.ok(requests.slice(3).every(r => r.condition === etag));
  state.allowed = false;
  await assert.rejects(read(name, entry, { scope }), { status: 403 });
  assert.equal(requests.length, 6);
  assert.ok(requests.slice(1).every(r => r.url === innerPath && r.incarnation === incarnation));
});

test("SDK 重验返回超限版本时取消传输，不回退缓存或复用失败结果", { timeout: 5000 }, async t => {
  const { read, state, requests, etag } = await fixture(t);
  await read(name, entry);
  state.oversized = true;
  await assert.rejects(read(name, entry), { status: 413, code: "CONTENT_TOO_LARGE" });
  state.oversized = false;
  assert.equal((await read(name, entry)).cacheHit, true);
  assert.deepEqual(requests.map(r => r.condition), [undefined, etag, etag]);
});

test("本地 SDK 沿用独立开发工作区和回环服务，禁止携带远程登录或退回外部配置", async t => {
  const { read, env, requests, state, bytes } = await fixture(t);
  const root = env.CAPSULE_CLIENT_HOME;
  env.CAPSULE_SKILL_MODE = "local";
  env.CAPSULE_LOCAL_WORKSPACE = root;
  env.CAPSULE_CLIENT_HOME = join(root, "client");
  state.local = true;
  assert.deepEqual((await read(name, entry)).bytes, bytes);
  assert.equal((await read(name, entry)).cacheHit, true);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(request => request.auth === undefined));
  env.CAPSULE_SERVER_URL = "https://remote.invalid";
  await assert.rejects(read(name, entry), { code: "LOCAL_DEVELOPMENT_INVALID" });
  env.CAPSULE_SKILL_MODE = "remote";
  await assert.rejects(read(name, entry), /运行模式不匹配/u);
  assert.equal(requests.length, 2);
});

test("固定内部库身份的 stat 一次请求取得版本，拒绝错误的回传身份", async t => {
  const { env, requests, incarnation } = await fixture(t);
  const code = [
    "import { statSkillCapsule } from " + JSON.stringify(new URL("../src/cli.mjs", import.meta.url).href),
    'console.log((await statSkillCapsule("work", { scope: "Print Seed" })).token)',
  ].join("\n");
  const run = id => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code],
    { env: { ...process.env, ...env, CAPSULE_SCOPE_INCARNATION: id } });
  assert.equal((await run(incarnation)).stdout.trim(), "v1");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].incarnation, incarnation);
  await assert.rejects(run(randomUUID()), /未确认原内部库身份/);
});
