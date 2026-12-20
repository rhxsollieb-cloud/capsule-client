import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { missingServer, serverFixture } from "./serverFixture.mjs";

test("内层 CLI 复用实体、挂载、租约及文件服务，跨 Skill 同名资源和缓存相互独立",
  { skip: missingServer, timeout: 90000 }, async (t) => {
    const { clientHome, directory, cli } = await serverFixture(t);
    const first = "设计 & 画布", second = "模板工具", name = "同名.txt";
    const inner = (...args) => cli("--scope", first, ...args);
    const other = (...args) => cli("--scope=" + second, ...args);
    await cli("create", first, "--kind", "code");
    await cli("create", second, "--kind", "code");
    const me = await cli("me");
    assert.equal((await inner("me")).principal.id, me.principal.id);
    assert.equal((await other("whoami")).principal.id, me.principal.id);
    const text = join(directory, "text.txt");
    const homes = new Set(), repositories = new Set();
    for (const [run, value] of [[cli, "外层"], [inner, "初稿"], [other, "参考"]]) {
      await writeFile(text, value);
      await run("create", name, "--body", text);
      await run("mount", name, "/" + name);
      assert.equal((await run("ls", "/")).items[0].name, name);
      assert.equal((await run("read", name)).body, value);
      const state = await run("sync", name);
      assert.equal(await readFile(join(state.repository, name), "utf8"), value);
      const { home } = await run("paths");
      assert.ok(state.repository.startsWith(join(home, "cache")));
      homes.add(home);
      repositories.add(state.repository);
    }
    assert.equal(homes.size, 3);
    assert.ok(homes.has(clientHome));
    assert.equal(repositories.size, 3);

    const id = randomUUID();
    const lease = await inner("lease-acquire", name, "--id", id, "--scope", "content");
    const before = await inner("stat", name);
    await writeFile(text, "修改后的内容");
    const after = await inner("put", name, text, "--token", before.token, "--lease", lease.lease.token);
    await inner("lease-release", name, "--id", id, "--lease", lease.lease.token);
    assert.notEqual(before.token, after.token);
    assert.equal((await inner("read", name)).body, "修改后的内容");
    assert.equal((await cli("read", name)).body, "外层");
    assert.equal((await other("read", name)).body, "参考");
    assert.equal((await inner("search", "/", "--text", "修改后")).items[0].name, name);
    assert.equal((await other("search", "/", "--text", "修改后")).items.length, 0);
    await assert.rejects(inner("stat", second));
    await assert.rejects(cli("--scope", name, "stat", first));
    const db = await inner("create", "记录", "--kind", "database");
    assert.equal((await inner("query", db.name, "--sql", "SELECT 1 AS ok")).items[0].ok, 1);
    assert.equal((await cli("list", "--kind", "database")).total, 0);
  });

test("内层 code 使用独立状态、子进程作用域与运行记录", { skip: missingServer, timeout: 60000 }, async (t) => {
  const { directory, cli } = await serverFixture(t);
  const name = "工作台", child = "处理器";
  const inner = (...args) => cli("--scope", name, ...args);
  await cli("create", name, "--kind", "code");
  const source = join(directory, "entry.mjs");
  await writeFile(source, [
    "const env = process.env;",
    "console.log(JSON.stringify([env.CAPSULE_SKILL_NAME, env.CAPSULE_SKILL_STATE, env.CAPSULE_SKILL_SCOPE,",
    "env.CAPSULE_SCOPE_INCARNATION, env.CAPSULE_TOKEN, env.CAPSULE_LEASE_TOKEN]));",
  ].join("\n"));
  const run = async (command) => {
    const code = await command("create", child, "--kind", "code");
    await command("put", child, "scripts/cli.mjs", source, "--token", code.token);
    const result = await command("run", child);
    const [skillName, state, scope, incarnation, token, lease] = JSON.parse(result.stdout);
    assert.equal(skillName, child);
    assert.equal(token, null);
    assert.equal(lease, null);
    return { state, scope, incarnation, log: result.logDatabase };
  };
  const inside = await run(inner), outside = await run(cli);
  assert.equal(inside.scope, name);
  assert.match(inside.incarnation, /^[a-f0-9-]{36}$/u);
  assert.equal(outside.scope, null);
  assert.equal(outside.incarnation, null);
  assert.notEqual(inside.log, outside.log);
  assert.notEqual(inside.state, outside.state);
  const { home } = await inner("paths");
  assert.ok(inside.state.startsWith(join(home, "skills")));
  assert.equal(inside.log, join(home, "client.sqlite"));
});

test("新建 Skill 直接继承完整标准胶囊类别，不要求安装或启动工作台", { skip: missingServer, timeout: 90000 }, async (t) => {
  const { cli } = await serverFixture(t);
  const { kinds } = await import("../src/commands/catalog.mjs");
  const host = "新工作台";
  await cli("create", host, "--kind", "code");
  for (const kind of kinds) {
    const created = await cli("--scope", host, "create", "内部-" + kind, "--kind", kind);
    assert.equal(created.kind, kind);
  }
  const list = await cli("--scope", host, "list", "--fields", "name,kind");
  assert.deepEqual(list.items.map(({ kind }) => kind).sort(), kinds.slice().sort());
  assert.equal((await cli("list")).total, 1);
});

test("业务扩展由宿主运行，复用安装和页面状态，内部运行记录独立并绑定已读取的代码版本",
  { skip: missingServer, timeout: 60000 }, async (t) => {
    const { cli, clientHome, directory, application } = await serverFixture(t);
    const { createScopedClient } = await import("../src/api/scope.mjs");
    const { runCapsule } = await import("../src/runtime/run.mjs");
    const host = "宿主", entry = join(directory, "entry.mjs");
    const skill = await cli("create", host, "--kind", "code");
    await writeFile(entry, [
      "const env = process.env;",
      "console.log(JSON.stringify({ scope: env.CAPSULE_SKILL_SCOPE, state: env.CAPSULE_SKILL_STATE,",
      "incarnation: env.CAPSULE_SCOPE_INCARNATION, sdk: env.CAPSULE_SKILL_SDK }));",
    ].join("\n"));
    await cli("put", host, "scripts/cli.mjs", entry, "--token", skill.token);
    const outer = await cli("run", host);
    const api = await createScopedClient({ serverUrl: application.url, home: clientHome, token: "integration-only-token" }, host);
    const child = await runCapsule(api.outer, host, [], { childScope: api.scope });
    const context = JSON.parse(child.stdout);
    assert.equal(context.scope, host);
    assert.equal(context.incarnation, api.scope.incarnation);
    assert.equal(context.state, JSON.parse(outer.stdout).state);
    assert.match(context.sdk, /^file:.*\/skills\/sdk\.mjs$/);
    assert.equal(child.logDatabase, join(api.config.home, "client.sqlite"));
    assert.notEqual(child.logDatabase, outer.logDatabase);
    const result = await cli("stat", host);
    await cli("update", host, "--description", "升级宿主", "--token", result.token);
    await assert.rejects(runCapsule(api.outer, host, [], { childScope: api.scope }), { code: "SCOPE_CHANGED" });
  });
