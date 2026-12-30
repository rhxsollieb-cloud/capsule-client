import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.mjs";
import { parseArguments } from "../src/commands/arguments.mjs";

const name = "Print Seed";
const prefix = "/api/scopes/Print%20Seed";
const library = "团队工作区";
const target = prefix + "/capsules/" + encodeURIComponent(library);
const incarnation = "83837203-886a-437f-9a03-794237c829fb";
const header = "X-Capsule-Scope-Incarnation";
const headers = { [header]: incarnation };
const declaration = "/api/capsules/Print%20Seed/content";
const descriptor = { name, incarnation, kinds: ["files"], commit: "host-version", permissions: { read: true, edit: false } };
const pinned = { CAPSULE_SCOPE_INCARNATION: incarnation };

async function fixture(t, respond, info = descriptor) {
  const home = await mkdtemp(join(tmpdir(), "capsule-scope-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { CAPSULE_CLIENT_HOME: home, CAPSULE_SERVER_URL: "https://scope.invalid", CAPSULE_TOKEN: "test-user" };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ path: pathname, method: init.method, scope: init.headers.get(header),
      proof: init.headers.get("X-Capsule-Lease"), token: init.headers.get("If-Match") });
    assert.equal(init.headers.get("Authorization"), "Bearer test-user");
    if (pathname === prefix) return Response.json(info, { headers });
    if (pathname === declaration) {
      assert.equal(searchParams.get("entry"), "capsule.extensions.json");
      return Response.json({}, { status: 404 });
    }
    return respond(pathname, init, searchParams);
  });
  async function run(args, extra = {}, code = 0) {
    let stdout = "", stderr = "";
    const io = { stdout: { write(chunk) { stdout += chunk; } }, stderr: { write(chunk) { stderr += chunk; } } };
    const exit = await main(["--scope", name, ...args, "--json-errors"], { ...env, ...extra }, io);
    assert.equal(exit, code, stderr || stdout);
    return JSON.parse(stdout);
  }
  return { home, run, calls };
}

test("宿主选择器与编辑范围、Skill 自身参数分别解析", () => {
  const lease = ["lease-acquire", library, "--id", incarnation, "--scope", "content"];
  assert.equal(parseArguments(lease).scope, undefined);
  const args = parseArguments(["--remote", "--scope", name, ...lease]);
  assert.equal(args.scope, name);
  assert.equal(args.values.scope, "content");
  assert.deepEqual(parseArguments(["run", "demo", "--", "--scope", name]).runtimeArgs, ["--scope", name]);
  for (const invalid of ["", "../host", "--scope", ".."]) {
    assert.throws(() => parseArguments(["--scope", invalid, "list"]));
  }
});

test("查询宿主和外层身份，复用内部身份下载，隔离同名原件缓存", async t => {
  const { home, run, calls } = await fixture(t, (path, init, query) => {
    if (path === "/api/access/me") return Response.json({ principal: { id: "employee" } });
    assert.equal(path, target + "/content");
    assert.equal(query.get("entry"), "assets/catalog.json");
    assert.equal(init.headers.has("If-None-Match"), false);
    return new Response("{}", { headers: { ...headers, "Content-Length": "2" } });
  }, { ...descriptor, kinds: ["x".repeat(13000)] });
  const discovery = await run(["extensions"]);
  assert.equal(discovery.incarnation, incarnation);
  assert.equal(discovery.truncated, true);
  assert.equal((await run(["me"], pinned)).principal.id, "employee");
  await run(["get", library, "assets/catalog.json", join(home, "catalog")], pinned);
  assert.deepEqual(calls.map(c => [c.path, c.scope]), [
    [prefix, null], [declaration, null],
    [prefix, null], ["/api/access/me", null],
    [prefix, null], [target + "/content", incarnation],
  ]);
  assert.equal(await readFile(join(home, "catalog"), "utf8"), "{}");
  assert.deepEqual(await readdir(join(home, "content-cache", "files")), [], "没有强 ETag 不发布缓存");
});

test("内部库条件下载兼容旧服务端 200，撤权、回执异常及网络错误不返回旧原件", async t => {
  const tag = text => '"' + createHash("sha1").update("blob " + text.length + "\0" + text).digest("hex") + '"';
  let mode = "first";
  const { home, run, calls } = await fixture(t, (path, init) => {
    assert.equal(path, target + "/content");
    const etag = init.headers.get("If-None-Match");
    assert.equal(etag, mode === "first" ? null : tag(mode === "legacy" ? "one" : "two"));
    if (mode === "offline") throw new Error("offline");
    if (mode === "denied") return Response.json({ code: "FORBIDDEN" }, { status: 403 });
    if (mode === "wrongTag") return new Response(null, { status: 304, headers: { ...headers, ETag: tag("one") } });
    if (mode === "unconfirmed") return new Response(null, { status: 304, headers: { ETag: etag } });
    const body = mode === "first" ? "one" : "two";
    return new Response(body, { headers: { ...headers, "Content-Length": "3", ETag: tag(body) } });
  });
  const download = (code = 0) => run(["get", library, "assets/file", join(home, mode)], pinned, code);
  await download();
  mode = "legacy";
  await download();
  assert.equal(await readFile(join(home, mode), "utf8"), "two");
  for (const [problem, code] of Object.entries({
    denied: "FORBIDDEN", wrongTag: "INVALID_RESPONSE", unconfirmed: "SCOPE_RESPONSE_INVALID", offline: "NETWORK_ERROR",
  })) {
    mode = problem;
    assert.equal((await download(1)).error.code, code);
    await assert.rejects(readFile(join(home, mode)), { code: "ENOENT" });
  }
  assert.equal(calls.filter(call => call.path === prefix).length, 6);
  assert.equal(calls.filter(call => call.path === target + "/content" && call.scope === incarnation).length, 6);
});

test("批量提交先绑定宿主，内部租约与原件全程使用同一身份及逐文件版本", async t => {
  const { home, run, calls } = await fixture(t, async (path, init, query) => {
    if (path === target) return Response.json({ kind: "files", token: "v1" }, { headers });
    if (path === target + "/lease") return Response.json({ lease: { token: "proof" } }, { headers });
    assert.equal(path, target + "/content");
    const last = query.get("entry") === "assets/catalog.json";
    assert.equal(await new Response(init.body).text(), last ? "{}" : "file");
    return Response.json({ commit: "commit", token: last ? "v3" : "v2" }, { headers });
  });
  await writeFile(join(home, "source"), "file");
  await writeFile(join(home, "index"), "{}");
  const manifest = join(home, "files.json");
  await writeFile(manifest, JSON.stringify([
    { local: "source", remote: "assets/file" }, { local: "index", remote: "assets/catalog.json" },
  ]));
  const result = await run(["put-batch", library, "--file", manifest, "--token", "v1"]);
  assert.equal(result.token, "v3");
  assert.deepEqual(result.counts, { completed: 2, remaining: 0 });
  assert.deepEqual(calls.map(c => [c.method, c.path, c.scope, c.proof, c.token]), [
    ["GET", prefix, null, null, null], ["GET", target, incarnation, null, null],
    ["POST", target + "/lease", incarnation, null, null],
    ["PUT", target + "/content", incarnation, "proof", "v1"],
    ["PUT", target + "/content", incarnation, "proof", "v2"],
    ["DELETE", target + "/lease", incarnation, "proof", null],
  ]);
});

test("不支持的命令、身份变化和丢失回执均不回退或重放", async t => {
  const { home, run, calls } = await fixture(t, async (path, init) => {
    if (init.method === "PUT") {
      await new Response(init.body).arrayBuffer();
      return Response.json({ commit: "unconfirmed" });
    }
    return Response.json({ code: "SCOPE_CHANGED", error: "changed" }, { status: 409 });
  });
  assert.equal((await run(["users"], pinned, 1)).error.code, "SCOPE_COMMAND_DENIED");
  assert.equal((await run(["stat", library], { CAPSULE_SCOPE_INCARNATION: "bad" }, 1)).error.code, "INVALID_SCOPE_INCARNATION");
  assert.equal((await run(["stat", library], pinned, 1)).error.code, "SCOPE_CHANGED");
  const source = join(home, "catalog");
  await writeFile(source, "{}");
  const result = await run(["put", library, "assets/catalog.json", source, "--token", "v1"], pinned, 1);
  assert.equal(result.error.unknownResult, true);
  assert.equal(result.error.code, "SCOPE_RESPONSE_INVALID");
  assert.deepEqual(calls.map(c => c.path), [prefix, declaration, target, prefix, target + "/content"]);
});

test("内部命令目录与通用命令共用声明，保留扩展、挂载与离线帮助，隔离宿主操作", async () => {
  const readHelp = async (...args) => {
    let stdout = "";
    const code = await main([...args, "help", "--json"], { CAPSULE_SERVER_URL: "invalid" }, {
      stdout: { write(chunk) { stdout += chunk; } }, stderr: { write(chunk) { assert.fail(chunk); } },
    });
    assert.equal(code, 0);
    return JSON.parse(stdout).groups.flatMap(group => group.commands.map(command => command.name)).sort();
  };
  const outer = await readHelp("--remote");
  const internal = await readHelp("--remote", "--scope", name);
  assert.deepEqual(await readHelp("--local", "--scope", name), internal);
  const inherited = internal.filter(command => outer.includes(command));
  assert.equal(inherited.length, 54);
  assert.deepEqual(internal.filter(command => !outer.includes(command)), ["channel", "extensions"]);
  for (const command of ["copy", "import", "create", "sync", "work", "run", "mount", "unmount", "move", "organize", "table-write", "office-write"])
    assert.ok(inherited.includes(command), command);
  for (const command of ["dev", "self-update", "users", "skill-start", "login", "backup-create", "office-open"])
    assert.ok(!internal.includes(command), command);
});

test("内部库描述兼容原 CLI 字段和 Skill 注册表，输出筛选与长结果导出保留身份", async t => {
  const { home, run } = await fixture(t, path => assert.fail("不应访问 " + path));
  const info = await run(["extensions", "--fields", "permissions,native,commands"], pinned);
  assert.equal(info.incarnation, incarnation);
  assert.equal(info.name, name);
  assert.equal(info.commit, descriptor.commit);
  assert.deepEqual(info.permissions, descriptor.permissions);
  assert.deepEqual(info.native, descriptor.kinds);
  assert.deepEqual(info.commands, {});
  const out = join(home, "scope.json");
  await run(["extensions", "--out", out], pinned);
  const full = JSON.parse(await readFile(out, "utf8"));
  assert.deepEqual(full.kinds, descriptor.kinds);
  assert.equal(full.scope, name);
  assert.equal(full.incarnation, incarnation);
});

test("内层共享挂载预演仅请求绑定库，裁剪输出保留所有入口和警告", async t => {
  const parent = "课程", path = "/" + parent + "/" + library;
  const alias = "/学习" + path;
  const { run, calls } = await fixture(t, route => {
    if (route === target + "/positions") return Response.json({ items: [], total: 0, nextOffset: null }, { headers });
    if (route === prefix + "/capsules/" + encodeURIComponent(parent) + "/positions")
      return Response.json({ items: [{ name: parent, path: "/课程" }, { name: parent, path: "/学习/课程" }],
        total: 2, nextOffset: null }, { headers });
    assert.equal(route, prefix + "/mounts/position");
    return Response.json({ path, aliases: [alias], token: "tree", items: [{ name: library, path }] }, { headers });
  });
  const mounted = await run(["mount", library, path, "--dry-run", "--fields", "name"], pinned);
  assert.equal(mounted.alreadyMounted, false);
  assert.deepEqual(mounted.targetAliases, [alias]);
  assert.match(mounted.warning, /所有入口/);
  const detached = await run(["unmount", path, "--dry-run", "--fields", "name"], pinned);
  assert.equal(detached.token, "tree");
  assert.deepEqual(detached.aliases, [alias]);
  assert.match(detached.warning, /所有入口/);
  assert.ok(calls.every(call => call.method === "GET" && (call.path === prefix ||
    call.path.startsWith(prefix + "/") && call.scope === incarnation)));
});
