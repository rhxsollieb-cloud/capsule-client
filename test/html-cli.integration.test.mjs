import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ContentCache } from "../src/cache/content-store.mjs";
import { inspectImportDirectory } from "../src/import/archive.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const options = { skip: missingServer, timeout: 60000 };

test("HTML 默认正文、显式入口与一次提交的资源共用版本，写入后刷新已缓存的默认原件", options, async (t) => {
  const { directory, cli, clientHome, application } = await serverFixture(t);
  const name = "交互图册", file = join(directory, "index.html");
  const initial = "<h1>图册</h1>";
  await writeFile(file, initial);
  const created = await cli("create", name, "--kind", "html", "--body", file);
  assert.equal(created.runtime, undefined);
  assert.equal((await cli("read", name)).entry, "index.html");
  const details = await cli("details", name);
  assert.equal(details.source.entry, "index.html");
  assert.equal(details.body, initial);
  await cli("get", name, join(directory, "saved.html"));
  const revised = initial + '<script src="app.js"></script>';
  await writeFile(file, revised);
  await writeFile(join(directory, "app.js"), "document.title = '图册';");
  const manifest = join(directory, "update.json");
  await writeFile(manifest, JSON.stringify(["app.js", "index.html"].map(remote => ({ local: remote, remote }))));
  const batch = ["put-batch", name, "--file", manifest, "--atomic"];
  const plan = await cli(...batch, "--dry-run");
  assert.equal(plan.token, created.token);
  const saved = await cli(...batch, "--token", plan.token);
  assert.equal(saved.items.length, 2);
  assert.equal(saved.items[0].commit, saved.items[1].commit);
  const cache = new ContentCache({ home: clientHome, serverUrl: application.url });
  assert.equal((await cache.read(cache.identity(name))).bytes.toString(), revised);
  const synced = await cli("sync", name);
  assert.equal(synced.commit, saved.items[0].commit);
  assert.equal(await readFile(join(synced.repository, "index.html"), "utf8"), revised);
  await assert.rejects(cli("run", name), /仅 code/);
});

test("HTML 导入要求根 index.html，批量文件和目录分别落在入口与完整目录，Skill 通道保留子页面", options, async (t) => {
  const { directory, cli } = await serverFixture(t);
  const root = join(directory, "dist"), name = "静态站点";
  await mkdir(join(root, "pages"), { recursive: true });
  await writeFile(join(root, "pages", "detail.html"), "<p>详情</p>");
  await assert.rejects(inspectImportDirectory(root, "html"), /缺少 index.html/);
  await writeFile(join(root, "index.html"), '<a href="pages/detail.html">详情</a>');
  await writeFile(join(root, "style.css"), "p{color:blue}");
  const list = join(directory, "import.json");
  await writeFile(list, JSON.stringify([
    { name: "单页", kind: "html", file: "dist/pages/detail.html" },
    { name, kind: "html", directory: "dist" },
  ]));
  const receipt = await cli("import-batch", list, "--verify");
  assert.equal(receipt.items[0].verified, true);
  assert.equal((await cli("read", "单页")).body, "<p>详情</p>");
  assert.equal((await cli("history", name)).items.length, 1);
  await cli("create", "设计工具", "--kind", "code");
  const inner = (...args) => cli("--scope", "设计工具", ...args);
  await inner("channel", "import", name, "--token", receipt.items[1].token);
  assert.equal((await inner("read", name, "pages/detail.html")).body, "<p>详情</p>");
  assert.equal((await inner("read", name, "style.css")).body, "p{color:blue}");
  await writeFile(join(root, ".ENV.local"), "synthetic");
  await assert.rejects(inspectImportDirectory(root, "html"), /凭据/);
});
