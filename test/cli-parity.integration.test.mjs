import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { missingServer, serverFixture } from "./serverFixture.mjs";

test("CLI完整文字替换、跨类型详述及位置组织共用真实服务端", { skip: missingServer, timeout: 60000 }, async (t) => {
  const { directory, cli } = await serverFixture(t);
  const bodyFile = join(directory, "body.txt");
  const original = Array.from({ length: 10000 }, (_, i) => `普通行${i}`).join("\n") + "\n旧目标\n最后一行";
  await writeFile(bodyFile, original);
  const document = await cli("create", "正文.txt", "--body", bodyFile);
  const edited = await cli("edit", document.name, "--old-text", "旧目标", "--new-text", "新目标", "--token", document.token);
  assert.equal(edited.replacements, 1);
  const download = join(directory, "完整下载.txt");
  await cli("get", document.name, download);
  assert.equal(await readFile(download, "utf8"), original.replace("旧目标", "新目标"));
  const found = await cli("search", "/", "--kind", "text", "--text", "新目标");
  const match = found.items.find((item) => item.name === document.name);
  assert.ok(match.matches.some((item) => item.line === 10001 && item.text.includes("新目标")));
  assert.ok(found.scanned && Number.isInteger(found.scanned.total));

  const detailsFile = join(directory, "details.txt");
  await writeFile(detailsFile, "旧详述");
  for (const [name, kind] of [["图片.png", "image"], ["记录库", "database"]]) {
    const created = await cli("create", name, "--kind", kind);
    const described = await cli("write-details", name, "--file", detailsFile, "--token", created.token);
    await cli("edit", name, "--old-text", "旧详述", "--new-text", "新详述", "--token", described.token);
    assert.equal((await cli("details", name)).body, "新详述");
  }
  const db = await cli("stat", "记录库");
  await cli("edit", db.name, "说明.md", "--old-text", "新详述", "--new-text", "显式文件详述", "--token", db.token);
  assert.equal((await cli("details", db.name)).body, "显式文件详述");
  const schema = await cli("query", db.name, "--sql", "SELECT name FROM sqlite_schema WHERE name='_cap_files'");
  assert.equal(schema.items[0].name, "_cap_files");

  for (const name of ["主题.md", "归档.md"]) {
    await cli("create", name, "--kind", "markdown");
    await cli("mount", name, "/" + name);
  }
  await cli("mount", document.name, "/主题.md/" + document.name);
  await cli("mount", document.name, "/归档.md/" + document.name);
  const before = await cli("where", document.name);
  assert.equal(before.items.length, 2);
  const state = await cli("organize", "--inspect");
  const planFile = join(directory, "plan.json");
  await writeFile(planFile, JSON.stringify({ version: 1, baseline: state.baseline, operations: [
    { operation: "unmount", path: "/归档.md/" + document.name },
    { operation: "move", path: "/主题.md/" + document.name, to: "/归档.md/" + document.name },
  ] }));
  const dry = await cli("organize", "--plan", planFile, "--dry-run");
  assert.equal(dry.dryRun, true);
  assert.equal((await cli("where", document.name)).items.length, 2);
  const applied = await cli("organize", "--plan", planFile);
  assert.equal(typeof applied.receipt, "string");
  const receipt = await cli("organize", "--receipt", applied.receipt, "--limit", "1");
  assert.equal(receipt.receipt, applied.receipt);
  const after = await cli("where", document.name);
  assert.deepEqual(after.items.map((item) => item.path), ["/归档.md/" + document.name]);
  assert.equal((await cli("stat", document.name)).commit, edited.commit);
  assert.ok(await cli("overview"));
});

test("批量位置预演文件可直接提交，基线变化时保留已审阅的计划", { skip: missingServer, timeout: 30000 }, async (t) => {
  const { directory, cli } = await serverFixture(t);
  const a = await cli("create", "书目.md", "--kind", "markdown");
  const b = await cli("create", "索引.md", "--kind", "markdown");
  await cli("mount", a.name, "/书目.md");
  await cli("mount", b.name, "/索引.md");
  const single = await cli("move", b.name, "--into", "/书目.md", "--dry-run");
  assert.equal(single.path, "/索引.md");
  assert.equal(single.to, "/书目.md/索引.md");
  const operations = join(directory, "operations.json");
  await writeFile(operations, JSON.stringify([{ operation: "move", path: single.path, to: single.to }]));

  const stale = join(directory, "stale-plan.json");
  await cli("organize", "--prepare", operations, "--out", stale);
  const preview = JSON.parse(await readFile(stale, "utf8"));
  assert.equal(preview.dryRun, true);
  assert.equal(preview.plan.baseline, preview.baseline);
  assert.equal((await cli("where", b.name)).items[0].path, "/索引.md");
  await cli("create", "新内容.md", "--kind", "markdown");
  await assert.rejects(cli("organize", "--plan", stale, "--json-errors"), (error) => JSON.parse(error.stdout).error.code === "VERSION_CONFLICT");
  assert.equal((await cli("where", b.name)).items[0].path, "/索引.md");

  const fresh = join(directory, "plan.json");
  await cli("organize", "--prepare", operations, "--fields", "path", "--out", fresh);
  const result = await cli("organize", "--plan", fresh, "--fields", "path");
  assert.equal(result.counts.move, 1);
  assert.equal(result.items[0].from, "/索引.md");
  const receipt = await cli("organize", "--receipt", result.receipt);
  assert.equal(receipt.items[0].path, "/书目.md/索引.md");
  assert.equal((await cli("stat", b.name)).commit, b.commit);
  assert.deepEqual((await cli("entries", b.name, "--directory=")).items.map(({ path, kind }) => ({ path, kind })),
    [{ path: "README.md", kind: "file" }]);
});

test("共享父子关系从预演到正式组织、断开、重新挂载、改名与移动", { skip: missingServer, timeout: 60000 }, async (t) => {
  const { directory, cli } = await serverFixture(t);
  const child = await cli("create", "讲义.md", "--kind", "markdown");
  for (const name of ["主题.md", "旧.md", "新.md", "课程.md"]) {
    await cli("create", name, "--kind", "markdown");
    if (name !== "课程.md") await cli("mount", name, "/" + name);
  }
  const alias = (path) => "/主题.md" + path;
  const source = "/旧.md/课程.md", destination = "/新.md/课程.md";
  const paths = async () => (await cli("where", child.name)).items.map((row) => row.path).sort();
  const check = async (root) => assert.deepEqual(await paths(), [root, alias(root)].map((path) => path + "/" + child.name).sort());
  for (const parent of ["旧.md", "新.md"]) await cli("mount", parent, alias("/" + parent));
  const mount = await cli("mount", "课程.md", source, "--dry-run");
  assert.deepEqual(mount.targetAliases, [alias(source)]);
  assert.equal((await cli("where", "课程.md")).total, 0);
  await cli("mount", "课程.md", source);
  await cli("mount", child.name, source + "/" + child.name);
  await check(source);
  assert.equal((await cli("ls", alias(source))).items[0].path, alias(source) + "/" + child.name);

  const preview = await cli("move", source, destination, "--dry-run", "--fields", "path");
  assert.deepEqual(preview.aliases, [alias(source)]);
  assert.deepEqual(preview.targetAliases, [alias(destination)]);
  const operations = join(directory, "move.json"), plan = join(directory, "scope.json");
  await writeFile(operations, JSON.stringify([{ operation: "move", path: source, to: destination }]));
  await cli("organize", "--prepare", operations, "--fields", "path", "--out", plan);
  const prepared = JSON.parse(await readFile(plan, "utf8"));
  assert.match(prepared.warning, /全部入口/);
  assert.deepEqual(prepared.counts, { operations: 1, move: 2, unmount: 2, mount: 2, affected: 6 });
  assert.ok(prepared.items.some((item) => item.operation === "unmount" && item.from === alias(source)));
  assert.ok(prepared.items.some((item) => item.operation === "mount" && item.path === alias(destination)));
  await check(source);
  const organized = await cli("organize", "--plan", plan);
  assert.deepEqual((await cli("organize", "--receipt", organized.receipt)).items, prepared.items);
  await check(destination);

  const drop = await cli("unmount", destination, "--dry-run");
  assert.deepEqual(drop.aliases, [alias(destination)]);
  assert.equal(drop.items.length, 2);
  await cli("unmount", destination, "--token", drop.token);
  assert.deepEqual(await paths(), []);
  await cli("mount", "课程.md", destination);
  await check(destination);

  const rename = join(directory, "rename.json"), target = "/旧.md/实训.md";
  await cli("rename", destination, "实训.md", "--into", "/旧.md", "--dry-run", "--out", rename);
  const renamed = await cli("rename", "--plan", rename);
  assert.ok(renamed.movedPositions.some((row) => row.from === alias(destination) && row.path === null));
  assert.ok(renamed.movedPositions.some((row) => row.from === null && row.path === alias(target)));
  await check(target);
  const move = await cli("move", target, "--into", "/新.md", "--dry-run");
  await cli("move", target, move.to, "--token", move.token);
  await check(move.to);
  const stale = await cli("unmount", move.to, "--dry-run");
  await cli("mount", "新.md", "/旧.md/新.md");
  await assert.rejects(cli("unmount", move.to, "--token", stale.token, "--json-errors"),
    (error) => JSON.parse(error.stdout).error.code === "VERSION_CONFLICT");
  assert.equal((await paths()).length, 4);
  assert.equal((await cli("stat", child.name)).commit, child.commit);
});
