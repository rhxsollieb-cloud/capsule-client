import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { splitScope } from "../src/commands/scope.mjs";
import { openDevelopment } from "../src/skills/development.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

test("开发模式统一解析前缀、环境和透传参数，拒绝冲突或非本机连接", async () => {
  const run = ["run", "测试", "--", "--remote"];
  assert.deepEqual(splitScope(["--scope", "宿主", "--local", ...run], {}), { mode: "local", scope: "宿主", argv: run });
  assert.equal(splitScope(run, { CAPSULE_SKILL_MODE: "local" }).mode, "local");
  assert.equal(splitScope(["--remote", ...run], { CAPSULE_SKILL_MODE: "local" }).mode, "remote");
  assert.throws(() => splitScope(["--local", "--remote", ...run], {}));
  assert.throws(() => splitScope(run, { CAPSULE_SKILL_MODE: "typo" }));
  assert.throws(() => splitScope(["--remote", ...run], { CAPSULE_LOCAL_WORKSPACE: "/dev" }));
  await assert.rejects(openDevelopment({
    CAPSULE_LOCAL_WORKSPACE: "/dev", CAPSULE_CLIENT_HOME: "/dev/client", CAPSULE_SERVER_URL: "https://example.org",
  }), { code: "LOCAL_DEVELOPMENT_INVALID" });
});

test("本地开发并发 CLI 共用持久开发库，远程、外层与内层互不迁移", { skip: missingServer, timeout: 60000 }, async t => {
  const { cli, clientHome } = await serverFixture(t);
  const name = "宿主";
  const local = (...args) => cli("--local", ...args);
  const inner = (...args) => local("--scope", name, ...args);
  await cli("--remote", "create", name, "--kind", "code");
  assert.equal((await local("list")).total, 0);
  await local("create", name, "--kind", "code");
  const resources = ["一", "二", "三"];
  await Promise.all(resources.map(key => inner("create", key)));
  assert.deepEqual((await inner("list")).items.map(item => item.name).sort(), resources.sort());
  assert.equal((await local("list")).total, 1);
  assert.equal((await cli("--remote", "--scope", name, "list")).total, 0);
  assert.equal((await cli("list")).total, 1);
  const { home } = await local("paths");
  assert.equal(home, join(clientHome, "development", "client"));
  assert.ok((await inner("paths")).home.startsWith(join(home, "scopes")));
  await assert.rejects(local("connection"), /本地开发库/);
  const active = await openDevelopment({ CAPSULE_CLIENT_HOME: clientHome }, { foreground: true });
  try {
    const id = randomUUID();
    const lease = await inner("lease-acquire", "一", "--id", id, "--scope", "content");
    await inner("lease-release", "一", "--id", id, "--lease", lease.lease.token);
  } finally {
    await active.close();
  }
  assert.equal((await inner("list")).total, 3);
});

test("本地导入并运行 Skill，子 CLI 和 SDK 复用本次服务且不继承线上凭据", { skip: missingServer, timeout: 60000 }, async t => {
  const { cli, directory, clientHome } = await serverFixture(t);
  const name = "演示工具";
  const source = join(directory, "source");
  await mkdir(join(source, "scripts"), { recursive: true });
  await writeFile(join(source, "SKILL.md"), "---\nname: local-tool\ndescription: 本地开发\n---\n# 示例\n");
  await writeFile(join(source, "scripts", "cli.mjs"), [
    'import { execFileSync } from "node:child_process";',
    'const e = process.env;',
    'const { openSkill } = await import(e.CAPSULE_SKILL_SDK);',
    'const sdk = await openSkill();',
    'const data = await sdk.execute(["list"]);',
    'const output = execFileSync(process.execPath, [e.CAPSULE_CLIENT_CLI, "--scope", e.CAPSULE_SKILL_NAME, "list"]);',
    'console.log(JSON.stringify({ mode: sdk.mode, url: e.CAPSULE_SERVER_URL, home: e.CAPSULE_CLIENT_HOME,',
    '  state: e.CAPSULE_SKILL_STATE, token: e.CAPSULE_TOKEN, lease: e.CAPSULE_LEASE_TOKEN, args: process.argv.slice(2),',
    '  sdk: data.items.map(item => item.name), cli: JSON.parse(output).items.map(item => item.name) }));',
    'await sdk.close();',
  ].join("\n"));
  await cli("--local", "import", source, name, "--kind", "code");
  await cli("--local", "--scope", name, "create", "测试资源");
  const run = async () => JSON.parse((await cli("--local", "run", name, "--", "--remote")).stdout);
  const result = await run();
  assert.equal(result.mode, "local");
  assert.match(result.url, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/);
  assert.equal(result.home, join(clientHome, "development", "client"));
  assert.equal(result.token, undefined);
  assert.equal(result.lease, undefined);
  assert.equal(result.state, (await run()).state);
  assert.deepEqual(result.cli, ["测试资源"]);
  assert.deepEqual(result.sdk, result.cli);
  assert.deepEqual(result.args, ["--remote"]);
  assert.equal((await cli("list")).total, 0);
});

test("显式 --remote 和 --local 覆盖相反的环境默认值，run 与 dev 的 SDK 均读取指定库",
  { skip: missingServer, timeout: 60000 }, async t => {
    const { application, directory, clientHome, cli } = await serverFixture(t, { token: "" });
    const source = join(directory, "sample"), scripts = join(source, "scripts");
    const entry = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
    await mkdir(scripts, { recursive: true });
    await writeFile(join(source, "SKILL.md"), "---\nname: mode-test\ndescription: 模式选择\n---\n# 示例\n");
    const read = [
      'const { openSkill } = await import(process.env.CAPSULE_SKILL_SDK);',
      'const sdk = await openSkill();',
      'const items = (await sdk.execute(["list"])).items;',
      'const info = JSON.stringify({ mode: sdk.mode, names: items.map(item => item.name) });',
      'await sdk.close();',
    ].join("\n");
    await writeFile(join(scripts, "cli.mjs"), read + "\nconsole.log(info);");
    await writeFile(join(scripts, "ui.mjs"), [read,
      'import { createServer } from "node:http";',
      'import { writeSync } from "node:fs";',
      'const server = createServer((request, response) => {',
      '  response.end(info);',
      '  if (request.url === "/probe") server.close();',
      '});',
      'server.listen(0, "127.0.0.1", () => {',
      '  const url = "http://127.0.0.1:" + server.address().port;',
      '  writeSync(3, JSON.stringify({ url }) + "\\n");',
      '});',
      'setTimeout(() => server.close(), 15000).unref();',
    ].join("\n"));
    for (const mode of ["local", "remote"]) {
      await cli("--" + mode, "import", source, "同名工具", "--kind", "code");
      await cli("--" + mode, "--scope", "同名工具", "create", mode + "-item");
    }
    for (const mode of ["remote", "local"]) {
      const env = { ...process.env, CAPSULE_SERVER_URL: application.url,
        CAPSULE_TOKEN: "", CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome,
        CAPSULE_SKILL_MODE: mode === "remote" ? "local" : "remote" };
      const expected = { mode, names: [mode + "-item"] };
      const args = [entry, "--" + mode];
      const { stdout } = await promisify(execFile)(process.execPath, [...args, "run", "同名工具"], { env, timeout: 15000 });
      assert.deepEqual(JSON.parse(JSON.parse(stdout).stdout), expected);
      const preview = spawn(process.execPath, [...args, "dev", "同名工具"], { env, timeout: 20000 });
      const closed = once(preview, "close");
      const lines = createInterface({ input: preview.stderr });
      let page;
      try {
        for await (const line of lines) {
          if (!line.startsWith("{")) continue;
          const { url } = JSON.parse(line);
          page = await (await fetch(new URL("/probe", url), { signal: AbortSignal.timeout(5000) })).json();
          break;
        }
        assert.deepEqual(page, expected);
        assert.equal((await closed)[0], 0);
      } finally {
        if (preview.exitCode === null && preview.signalCode === null) preview.kill();
        await closed;
      }
    }
  });
