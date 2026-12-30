import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { main, dispatch } from "../src/cli.mjs";
import { ApiClient } from "../src/api/client.mjs";
import { parseArguments } from "../src/commands/arguments.mjs";
import { help } from "../src/commands/help.mjs";
import { printResult } from "../src/commands/output.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const parent = "品牌图文工作流";
const name = "套图直出工作流.md";
const path = "/" + parent + "/" + name;

test("从帮助找到直属下级、创建和位置命令，常见误用直接提示正确入口", () => {
  assert.match(help(), /ls \/父路径/);
  assert.match(help("mounts"), /position 虚拟路径[\s\S]*where 名称/);
  assert.equal(JSON.parse(help("create", { json: true })).options.into.type, "string");
  for (const command of ["list", "entries"]) assert.match(help(command), /ls \/父路径/);
  assert.throws(() => parseArguments(["capsules", "list"]), /帮助组.*capsule list.*ls/);
  assert.throws(() => parseArguments(["mounts"]), /帮助组.*mount 名称/);
  assert.throws(() => parseArguments(["position", name]), /where 名称/);
  assert.throws(() => parseArguments(["list", path]), /ls/);
  assert.throws(() => parseArguments(["entries", path]), /ls/);
  assert.throws(() => parseArguments(["create", path]), /--into/);
  assert.throws(() => parseArguments(["create", name, "--into="]), /--into/);
});

test("新建 Markdown 下级只传一次名称，父路径缺失和同名冲突都不留下额外挂载", {
  skip: missingServer, timeout: 30000,
}, async t => {
  const { cli, directory } = await serverFixture(t);
  const root = await cli("create", parent, "--kind", "markdown", "--into", "/");
  assert.equal(root.path, "/" + parent);
  const file = join(directory, "body.md");
  await writeFile(file, Array.from({ length: 82 }, (_, i) => String(i + 1)).join("\n"));
  const create = into => cli("create", name, "--kind", "markdown", "--body", file, "--into", into);
  await assert.rejects(create("/不存在/" + parent), /位置不存在/);
  assert.equal((await cli("list", "--query", name)).total, 0);
  const child = await create(root.path);
  assert.equal(child.path, path);
  assert.equal(child.kind, "markdown");
  assert.equal(child.name, name);
  assert.deepEqual((await cli("ls", root.path)).items.map(item => item.path), [path]);
  assert.deepEqual((await cli("entries", parent)).items.map(item => item.path), ["README.md"]);
  const first = await cli("read", name);
  assert.equal(first.lines.nextLine, 81);
  const last = await cli("read", name, "--from", String(first.lines.nextLine));
  assert.equal(last.body, "81\n82");
  assert.equal(last.token, child.token);
  await assert.rejects(create("/"), /已占用/);
  assert.deepEqual((await cli("where", name)).items, [{ name, path }]);
  const plain = await cli("create", "普通.md");
  assert.equal(plain.kind, "text");
  assert.equal((await cli("where", plain.name)).total, 0);
});

test("read --raw 续读提示仅写入诊断，末页不提示下一行 null", async () => {
  for (const nextLine of [81, null]) {
    let stdout = "", stderr = "";
    await printResult({ body: "正文", lines: { truncated: true, nextLine } }, { command: "read", output: { raw: true } }, {
      stdout: { write(text) { stdout += text; } }, stderr: { write(text) { stderr += text; } },
    });
    assert.equal(stdout, "正文");
    assert.match(stderr, nextLine ? /--from 81/ : /已到末尾/);
    assert.doesNotMatch(stderr, /null/);
  }
});

test("父胶囊只读时在首次写入之前停止", async () => {
  const calls = [];
  const api = new ApiClient({ serverUrl: "https://backend.invalid" }, async (url, init) => {
    calls.push(init.method);
    return Response.json(new URL(url).pathname === "/api/mounts"
      ? { items: [], total: 0, nextOffset: null }
      : { name: parent, permissions: { edit: false } });
  });
  await assert.rejects(dispatch(parseArguments(["create", name, "--into", "/" + parent]), api), { status: 403 });
  assert.deepEqual(calls, ["GET", "GET"]);
});

test("创建与挂载分别校验回执，第二步失败或超时保留已创建版本且不重试", async t => {
  const home = await mkdtemp(join(tmpdir(), "capsule-create-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const saved = { name, token: "v1", commit: "commit-1", eventId: "create-1" };
  let mode;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const route = new URL(url).pathname;
    calls.push([route, init.method]);
    if (route === "/api/capsules") {
      assert.deepEqual(JSON.parse(init.body), { name, description: "", kind: "markdown" });
      return Response.json(mode === "invalid" ? { ...saved, name: "另一个" } : saved);
    }
    assert.deepEqual(JSON.parse(init.body), { name, path: "/" + name });
    if (mode === "timeout") throw new Error("timeout");
    if (mode === "wrong-path") return Response.json({ name, path });
    return Response.json({ code: "FORBIDDEN", error: "权限变化" }, { status: 403 });
  });
  for (mode of ["invalid", "timeout", "wrong-path", "denied"]) {
    calls.length = 0;
    let output = "";
    const exit = await main(["create", name, "--kind", "markdown", "--into", "/", "--json-errors"],
      { CAPSULE_SERVER_URL: "https://backend.invalid", CAPSULE_TOKEN: "test-only", CAPSULE_CLIENT_HOME: home },
      { stdout: { write(text) { output += text; } }, stderr: { write() {} } });
    assert.equal(exit, 1);
    const { error, result } = JSON.parse(output);
    if (mode === "invalid") {
      assert.deepEqual(calls, [["/api/capsules", "POST"]]);
      assert.equal(error.eventId, saved.eventId);
      assert.equal(error.unknownResult, true);
      continue;
    }
    assert.deepEqual(calls, [["/api/capsules", "POST"], ["/api/mounts", "POST"]]);
    assert.equal(error.unknownResult, mode === "denied" ? undefined : true);
    assert.match(error.message, /where.*mount.*勿重复创建/);
    assert.deepEqual(result, { ...saved, targetPath: "/" + name, status: mode === "denied" ? "mount-failed" : "mount-unknown" });
  }
});
