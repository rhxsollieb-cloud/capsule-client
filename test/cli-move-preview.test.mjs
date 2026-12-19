import assert from "node:assert/strict";
import test from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { parseArguments } from "../src/commands/arguments.mjs";
import { mountCommand } from "../src/commands/mounts.mjs";
import { printResult } from "../src/commands/output.mjs";

const name = "词形索引.md";
const source = "/旧主题.md/" + name;
const parent = "/影视术语词表.md";
const destination = parent + "/" + name;
const child = "说明.md";

function fixture({ positions = [{ name, path: source }], conflict = false, aliases = [], parents = [parent] } = {}) {
  const calls = [];
  const api = new ApiClient({ serverUrl: "http://backend.invalid", token: "" }, async (address, request) => {
    const url = new URL(address);
    calls.push({ path: decodeURIComponent(url.pathname), query: Object.fromEntries(url.searchParams), method: request.method,
      ...(request.body ? { body: JSON.parse(request.body) } : {}) });
    if (url.pathname.endsWith("/positions")) {
      const rows = decodeURIComponent(url.pathname) === "/api/capsules" + parent + "/positions"
        ? parents.map((path) => ({ path, name: parent.slice(1) })) : positions;
      const start = Number(url.searchParams.get("offset")), end = start + Number(url.searchParams.get("limit"));
      return Response.json({ items: rows.slice(start, end), total: rows.length, nextOffset: end < rows.length ? end : null });
    }
    if (url.pathname === "/api/mounts/position") return Response.json({ path: source, token: "preview-tree-token", aliases,
      items: [{ name, path: source }, { name: child, path: source + "/" + child }] });
    if (url.pathname === "/api/mounts") {
      if (request.method === "POST") return Response.json(JSON.parse(request.body));
      assert.equal(request.method, "DELETE");
      assert.equal(new Headers(request.headers).get("If-Match"), "preview-tree-token");
      return Response.json({ path: source, removed: true });
    }
    if (url.pathname === "/api/mounts/move") {
      if (conflict) return Response.json({ error: "位置已变化", code: "VERSION_CONFLICT" }, { status: 409 });
      return Response.json({ path: destination, moved: 2 });
    }
    assert.fail("Unexpected route " + url.pathname);
  });
  const run = (...args) => mountCommand(api, parseArguments(args));
  return { calls, run, move: (...args) => run("move", ...args) };
}

test("按唯一胶囊名预演移动，定位目标父节点并给出子树的具体去向", async () => {
  const { calls, move } = fixture();
  const { warning, ...preview } = await move(name, "--into", parent, "--dry-run");
  assert.match(warning, /所有入口/);
  assert.deepEqual(preview, { dryRun: true, path: source, to: destination, token: "preview-tree-token", affected: 2,
    aliases: [], targetAliases: [],
    items: [{ name, from: source, path: destination }, { name: child, from: source + "/" + child, path: destination + "/" + child }] });
  assert.deepEqual(calls.map(({ method }) => method), ["GET", "GET", "GET"]);
  assert.deepEqual(calls[0].query, { limit: "2" });
  assert.deepEqual(calls[1].query, { path: source });
  assert.deepEqual(calls[2].query, { limit: "100", offset: "0" });
});

test("共享父节点的源与目标入口分开列出，翻页读取目标并保留命令输出范围", async () => {
  const aliases = ["/音频.md" + source];
  const otherParents = Array.from({ length: 100 }, (_, i) => "/入口" + i + parent);
  const { calls, move, run } = fixture({ aliases, parents: [...otherParents, parent] });
  const preview = await move(source, destination, "--dry-run");
  assert.deepEqual(preview.aliases, aliases);
  assert.deepEqual(preview.targetAliases, otherParents.map((path) => path + "/" + name));
  assert.equal(preview.items.length, 2);
  assert.equal(calls.at(-1).query.offset, "100");
  const mounted = await run("mount", name, destination, "--dry-run");
  assert.deepEqual(mounted.targetAliases, preview.targetAliases);
  assert.equal(mounted.alreadyMounted, false);
  assert.ok(calls.every(({ method }) => method === "GET"));
  let output;
  await printResult(preview, { output: { fields: ["path"] } }, { stdout: { write: (text) => { output = JSON.parse(text); } } });
  assert.deepEqual(output.aliases, aliases);
  assert.deepEqual(output.targetAliases, preview.targetAliases);
  assert.ok(output.warning);
  assert.deepEqual(await run("mount", name, destination), { name, path: destination });
  assert.equal(calls.at(-1).method, "POST");
});

test("卸载允许有下级，预演和 position 携同一可见范围，提交只发送一次带原 token 的 DELETE", async () => {
  const aliases = ["/视频.md" + source];
  const { run, calls } = fixture({ aliases });
  const position = await run("position", source);
  const preview = await run("unmount", source, "--dry-run");
  assert.deepEqual(position.aliases, aliases);
  assert.deepEqual(preview.aliases, aliases);
  assert.deepEqual(preview.items, position.items);
  assert.equal(preview.affected, 2);
  assert.match(preview.warning, /下级关系/);
  assert.equal(preview.token, position.token);
  assert.throws(() => parseArguments(["unmount", source]), /--token/);
  assert.throws(() => parseArguments(["unmount", source, "--dry-run", "--token", "token"]), /--token/);
  assert.deepEqual(await run("unmount", source, "--token", preview.token), { path: source, removed: true });
  assert.deepEqual(calls.map(({ method }) => method), ["GET", "GET", "DELETE"]);
});

test("预演拒绝同关系移动、跨父伪造入口、无效目标和直接循环", async () => {
  const { move, run, calls } = fixture({ aliases: ["/其他父.md/" + name] });
  await assert.rejects(move(source, "/第二处.md" + source, "--dry-run"), { status: 400 });
  await assert.rejects(run("mount", name, source + "/" + name, "--dry-run"), { status: 400 });
  assert.equal(calls.length, 0);
  await assert.rejects(run("unmount", source, "--dry-run"), { code: "INVALID_RESPONSE" });
  await assert.rejects(fixture({ parents: [] }).move(source, destination, "--dry-run"), { code: "MOUNT_NOT_FOUND" });
  const subtree = fixture({ positions: [{ name: child, path: "/" + child }] });
  await assert.rejects(subtree.move(source, "--into", "/" + child, "--dry-run"), /目标父胶囊/);
});

test("正式移动携预演token，仅发送一条写入，遇版本冲突不换token重放", async () => {
  for (const conflict of [false, true]) {
    const { calls, move } = fixture({ conflict });
    const apply = move(source, "--into", parent, "--token", "preview-tree-token");
    if (conflict) await assert.rejects(apply, { code: "VERSION_CONFLICT", status: 409 });
    else assert.deepEqual(await apply, { path: destination, moved: 2 });
    assert.deepEqual(calls, [{ path: "/api/mounts/move", query: {}, method: "POST",
      body: { path: source, to: destination, token: "preview-tree-token" } }]);
  }
});

test("无挂载或多挂载不选择源，绝对虚拟路径可直接预演移到根", async () => {
  for (const [paths, code] of [[[], "MOUNT_NOT_FOUND"], [[source, "/第二处.md/" + name], "MOUNT_AMBIGUOUS"]]) {
    const { calls, move } = fixture({ positions: paths.map(path => ({ name, path })) });
    await assert.rejects(move(name, "--into", parent, "--dry-run"), { code });
    assert.equal(calls.length, 1);
  }
  const { calls, move } = fixture();
  const preview = await move(source, "--into", "/", "--dry-run");
  assert.equal(preview.to, "/" + name);
  assert.equal(calls.length, 1);
  await assert.rejects(move(source, "--into", source, "--dry-run"), { status: 400 });
  assert.equal(calls.length, 1);
});
