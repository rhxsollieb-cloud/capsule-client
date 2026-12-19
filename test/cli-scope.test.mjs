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
const pinned = { CAPSULE_SCOPE_INCARNATION: incarnation };

async function fixture(t, respond) {
  const home = await mkdtemp(join(tmpdir(), "capsule-scope-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { CAPSULE_CLIENT_HOME: home, CAPSULE_SERVER_URL: "https://scope.invalid", CAPSULE_TOKEN: "test-user" };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ path: pathname, method: init.method, scope: init.headers.get(header),
      proof: init.headers.get("X-Capsule-Lease"), token: init.headers.get("If-Match") });
    assert.equal(init.headers.get("Authorization"), "Bearer test-user");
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
    if (path === prefix) return Response.json({ name, incarnation, kinds: ["x".repeat(13000)] }, { headers });
    if (path === "/api/access/me") return Response.json({ principal: { id: "employee" } });
    assert.equal(path, target + "/content");
    assert.equal(query.get("entry"), "assets/catalog.json");
    assert.equal(init.headers.has("If-None-Match"), false);
    return new Response("{}", { headers: { ...headers, "Content-Length": "2" } });
  });
  assert.equal((await run(["extensions"])).incarnation, incarnation);
  assert.equal((await run(["me"], pinned)).principal.id, "employee");
  await run(["get", library, "assets/catalog.json", join(home, "catalog")], pinned);
  assert.deepEqual(calls.map(c => [c.path, c.scope]), [
    [prefix, null], ["/api/access/me", null], [target + "/content", incarnation],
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
  assert.equal(calls.length, 6);
});

test("批量提交先绑定宿主，内部租约与原件全程使用同一身份及逐文件版本", async t => {
  const { home, run, calls } = await fixture(t, async (path, init, query) => {
    if (path === prefix) return Response.json({ name, incarnation }, { headers });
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
  assert.equal((await run(["sync", library], pinned, 1)).error.code, "CLI_SCOPE_UNSUPPORTED");
  assert.equal((await run(["stat", library], { CAPSULE_SCOPE_INCARNATION: "bad" }, 1)).error.code, "INVALID_SCOPE_INCARNATION");
  assert.equal((await run(["stat", library], pinned, 1)).error.code, "SCOPE_CHANGED");
  const source = join(home, "catalog");
  await writeFile(source, "{}");
  const result = await run(["put", library, "assets/catalog.json", source, "--token", "v1"], pinned, 1);
  assert.equal(result.error.unknownResult, true);
  assert.equal(result.error.code, "SCOPE_RESPONSE_INVALID");
  assert.deepEqual(calls.map(c => c.path), [target, target + "/content"]);
});
