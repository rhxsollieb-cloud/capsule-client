import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createScopedClient } from "../src/api/scope.mjs";
import { main } from "../src/cli.mjs";
import { parseArguments } from "../src/commands/arguments.mjs";
import { help } from "../src/commands/help.mjs";
import { splitScope } from "../src/commands/scope.mjs";
import { leasedApi } from "../src/operations/leases.mjs";

function capture() {
  const result = { output: "", errors: "" };
  result.stdout = { write: (data) => { result.output += data; } };
  result.stderr = { write: (data) => { result.errors += data; } };
  return result;
}
async function configuration(t) {
  const home = await mkdtemp(join(tmpdir(), "scoped-client-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { serverUrl: "https://service.invalid", token: "test-token", home };
}

test("作用域请求沿用凭证保护，宿主更名保留缓存、同名重建不复用缓存", async (t) => {
  const config = await configuration(t);
  const log = [];
  const descriptor = { name: "工作台 & 资料", incarnation: randomUUID(), kinds: ["text"] };
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname;
    log.push({ path, headers: options.headers });
    return Response.json(descriptor, { headers: { "X-Capsule-Scope-Incarnation": descriptor.incarnation } });
  };
  const api = await createScopedClient(config, descriptor.name, fetcher);
  const prefix = "/api/scopes/" + encodeURIComponent(descriptor.name);
  const lease = leasedApi(api, "lease-proof");
  await lease.putText("稿件", "正文.md", "测试", "version");
  await lease.json(api.path("稿件", "read"));
  assert.deepEqual(log.map(({ path }) => path), [prefix, prefix + api.path("稿件", "content").slice(4), prefix + api.path("稿件", "read").slice(4)]);
  assert.equal(log[1].headers.get("X-Capsule-Scope-Incarnation"), descriptor.incarnation);
  assert.equal(log[1].headers.get("X-Capsule-Lease"), "lease-proof");
  assert.equal(log[2].headers.get("X-Capsule-Lease"), null);
  assert.equal(log[1].headers.get("If-Match"), "version");
  assert.equal(log[0].headers.get("Authorization"), "Bearer test-token");
  assert.equal(Object.keys(api).includes("outer"), false);
  assert.equal(api.outer.config.home, config.home);
  assert.notEqual(api.config.home, config.home);
  await assert.rejects(api.json("/api/access/me"), { code: "INVALID_SCOPE_PATH" });
  await assert.rejects(api.json("/api/scopes/elsewhere/overview"), { code: "INVALID_SCOPE_PATH" });
  await assert.rejects(createScopedClient(api.config, "另一个作用域", fetcher), { code: "INVALID_SCOPE" });
  assert.equal(log.length, 3);
  descriptor.name = "改名后";
  assert.equal((await createScopedClient(config, descriptor.name, fetcher)).config.home, api.config.home);
  descriptor.incarnation = randomUUID();
  assert.notEqual((await createScopedClient(config, descriptor.name, fetcher)).config.home, api.config.home);
});

test("作用域解析拒绝不匹配登记以及重定向的缓存目录", async (t) => {
  const config = await configuration(t);
  const descriptor = { name: "工作台", incarnation: randomUUID(), kinds: ["text"] };
  const fetcher = async () => Response.json(descriptor);
  await assert.rejects(createScopedClient(config, "另一名称", fetcher), { code: "INVALID_SCOPE" });
  await assert.rejects(createScopedClient(config, "工作台", async () =>
    Response.json({ ...descriptor, incarnation: "../external" })), { code: "INVALID_SCOPE" });
  await symlink(config.home, join(config.home, "scopes"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(createScopedClient(config, "工作台", fetcher), { code: "INVALID_SCOPE" });
});

test("前缀不吞租约选项或 Skill 原始参数，统一参数校验只在作用域内开放自定义类别", () => {
  const args = ["lease-acquire", "文本", "--scope", "content", "--id", randomUUID()];
  assert.deepEqual(splitScope(["--scope", "设计", ...args], {}), { scope: "设计", argv: args, mode: "remote" });
  assert.deepEqual(splitScope(["run", "工具", "--", "--scope", "A"], {}).argv, ["run", "工具", "--", "--scope", "A"]);
  assert.throws(() => splitScope(["--scope", "B"], { CAPSULE_SKILL_SCOPE: "A" }), { code: "SCOPE_CHANGED" });
  for (const command of [["create", "图层", "--kind", "design-layer"], ["list", "--kind", "design-layer"]]) {
    assert.throws(() => parseArguments(command), /类别/);
    assert.equal(parseArguments(command, { scoped: true }).values.kind, "design-layer");
  }
});

test("作用域帮助只公开内部基础命令，禁止错误降级为外部操作", async (t) => {
  const config = await configuration(t);
  const schema = JSON.parse(help(undefined, { json: true, scope: "设计" }));
  const supported = new Set(schema.groups.flatMap(({ commands }) => commands.map(({ name }) => name)));
  assert.equal(schema.scope, "设计");
  for (const name of ["run", "put", "sync", "mount", "query", "office-write", "me", "whoami"]) assert(supported.has(name));
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ code: "SCOPE_NOT_FOUND", error: "未找到内部库" }, { status: 404 });
  });
  const env = { CAPSULE_TOKEN: config.token, CAPSULE_CLIENT_HOME: config.home, CAPSULE_SERVER_URL: config.serverUrl };
  for (const args of [["users"], ["connection"], ["backups"], ["office-status"], ["skill-status", "目标"]]) {
    assert(!supported.has(args[0]));
    const io = capture();
    assert.equal(await main(["--scope", "设计", ...args, "--json-errors"], env, io), 1);
    assert.equal(JSON.parse(io.output).error.code, "SCOPE_COMMAND_DENIED");
  }
  assert.equal(calls, 0);
  const io = capture();
  assert.equal(await main(["--scope", "设计", "put", "文档", "/not-a-file", "--token", "t", "--json-errors"], env, io), 1);
  assert.equal(JSON.parse(io.output).error.code, "SCOPE_NOT_FOUND");
  assert.equal(calls, 1);
});
