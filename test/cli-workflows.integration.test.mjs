import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parseArguments } from "../src/commands/arguments.mjs";
import { dispatch } from "../src/commands/dispatch.mjs";
import { help } from "../src/commands/help.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const options = { skip: missingServer, timeout: 30000 };
const readJson = async file => JSON.parse(await readFile(file, "utf8"));

test("批量帮助给出可解析清单，误填字段时定位到具体项", async () => {
  assert.match(help(), /search \/父路径 --text/);
  assert.match(help("content"), /edit 名称/);
  for (const command of ["edit", "organize", "import-batch", "put-batch"]) {
    const schema = JSON.parse(help(command, { json: true }));
    const example = schema.help.split("\n").find(line => line.startsWith("[{"));
    assert.equal(JSON.parse(example).length, 1);
    assert.ok(help(command).includes(example));
  }
  const run = (command, row) => dispatch(parseArguments([command, "--prepare", "-"]), {}, {
    stdin: [Buffer.from(JSON.stringify([row]))],
  });
  await assert.rejects(run("organize", { operation: "move", from: "/甲", to: "/乙/甲" }), /第 1 项.*path.*to/);
  await assert.rejects(run("edit", { name: "甲", oldText: "旧", newText: "新" }), /第 1 项.*replacements/);
});

test("普通和跨页搜索区分摘录列与命中列，复制并挂载保留附件和来源", options, async t => {
  const { directory, cli } = await serverFixture(t);
  const file = join(directory, "正文.md");
  await writeFile(file, "欢迎使用晨光杯\n" + "例".repeat(300) + "晨光杯和晨光杯");
  const doc = await cli("create", "产品.md", "--kind", "markdown", "--into", "/", "--body", file);
  const saved = await cli("put", doc.name, "assets/说明.txt", file, "--token", doc.token);
  for (const mode of [[], ["--scan-all"]]) {
    const result = await cli("search", doc.path, "--text", "晨光杯", ...mode);
    const matches = result.items[0].matches.filter(match => match.entry === "README.md");
    assert.equal(matches[0].column, 1);
    assert.equal(matches[0].matchColumn, 5);
    assert.ok(matches[1].column > 1);
    assert.equal(matches[1].matchColumn, 301);
  }
  const copy = token => cli("copy", doc.name, "副本.md", "--token", token, "--into", doc.path);
  await assert.rejects(copy(doc.token), /变化/);
  assert.equal((await cli("ls", doc.path)).total, 0);
  const cloned = await copy(saved.token);
  assert.equal(cloned.path, doc.path + "/副本.md");
  assert.equal((await cli("where", cloned.name)).items[0].path, cloned.path);
  assert.equal((await cli("read", cloned.name, "assets/说明.txt")).body, await readFile(file, "utf8"));
  assert.equal((await cli("stat", doc.name)).token, saved.token);
});

test("保存导入及批量编辑预演后，终端可判断阻塞数，字段筛选保留原因", options, async t => {
  const { directory, cli } = await serverFixture(t);
  const manifest = join(directory, "清单.json");
  await writeFile(join(directory, "价格表.txt"), "原价");
  const existing = await cli("create", "旧版.txt", "--body", join(directory, "价格表.txt"));
  const rows = [existing.name, "新版.txt"].map(name => ({ file: "价格表.txt", name, kind: "text" }));
  await writeFile(manifest, JSON.stringify(rows));
  const target = join(directory, "预演.json");
  const summary = await cli("import-batch", manifest, "--dry-run", "--fields", "name", "--out", target);
  assert.equal(summary.canApply, false);
  assert.equal(summary.blockedCount, 1);
  const preview = await readJson(target);
  assert.equal(preview.items[0].code, "NAME_OCCUPIED");
  assert.equal(preview.items[1].status, "ready");
  assert.equal(preview.items[1].kind, "text");
  await writeFile(manifest, JSON.stringify([{ ...rows[1], path: "/缺少父项/新版.txt" }]));
  await assert.rejects(cli("import-batch", manifest, "--dry-run"), /第 1 项.*缺少父项.*排在子项之前/);
  await writeFile(manifest, JSON.stringify([{ name: existing.name, replacements: [{ oldText: "现价", newText: "新价" }] }]));
  const plan = join(directory, "编辑预演.json");
  const blocked = await cli("edit", "--prepare", manifest, "--fields", "name", "--out", plan);
  assert.equal(blocked.canApply, false);
  assert.equal(blocked.blockedCount, 1);
  assert.equal((await readJson(plan)).items[0].blockedBy, "MATCH_COUNT_CHANGED");
  assert.equal((await cli("list")).total, 1);
});

test("附件计划沿用提交模式和原版本，拒绝改动、截断及过期计划", options, async t => {
  const { directory, cli } = await serverFixture(t);
  const doc = await cli("create", "附件", "--kind", "files");
  const file = join(directory, "附件.json"), plan = join(directory, "预演.json");
  const rows = ["参数.txt", "说明.txt"].map(local => ({ local, remote: "assets/" + local }));
  for (const { local } of rows) await writeFile(join(directory, local), "附件");
  await writeFile(file, JSON.stringify(rows));
  const batch = (...args) => cli("put-batch", doc.name, "--file", file, ...args);
  await batch("--dry-run", "--atomic", "--fields", "name", "--out", plan);
  const preview = await readJson(plan);
  const apply = () => batch("--plan", plan);
  await assert.rejects(batch("--plan", plan, "--atomic"), /沿用/);
  await writeFile(plan, JSON.stringify({ ...preview, atomic: false }));
  await assert.rejects(apply(), /变化/);
  await writeFile(plan, JSON.stringify({ ...preview, items: preview.items.slice(1) }));
  await assert.rejects(apply(), /完整/);
  await writeFile(plan, JSON.stringify(preview));
  await writeFile(file, JSON.stringify(rows.slice().reverse()));
  await assert.rejects(apply(), /变化/);
  await writeFile(file, JSON.stringify(rows));
  assert.equal((await cli("stat", doc.name)).token, doc.token);
  const result = await apply();
  assert.equal(result.atomic, true);
  assert.equal(result.counts.completed, 2);
  assert.equal(result.items[0].commit, result.items[1].commit);
  await assert.rejects(apply(), /版本已变化/);
  const updated = join(directory, "逐项预演.json");
  await batch("--dry-run", "--out", updated);
  await writeFile(join(directory, rows[0].local), "修改文件长度");
  await assert.rejects(batch("--plan", updated), /文件已变化/);
  assert.equal((await cli("stat", doc.name)).token, result.token);
});
