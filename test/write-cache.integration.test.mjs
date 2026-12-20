import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ContentCache, contentLimits } from "../src/cache/content-store.mjs";
import { cacheDirectory } from "../src/cache/sync.mjs";
import { git } from "../src/system/process.mjs";
import { dispatch } from "../src/commands/dispatch.mjs";
import { parseArguments } from "../src/commands/arguments.mjs";
import { ApiClient } from "../src/api/client.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const options = { skip: missingServer, timeout: 60000 };

async function fixture(t) {
  const state = await serverFixture(t);
  const config = { home: state.clientHome, serverUrl: state.application.url };
  const cache = new ContentCache(config);
  const name = "课程.md";
  const file = join(state.directory, "source.md");
  await writeFile(file, "原文");
  const original = await state.cli("create", name, "--kind", "markdown", "--body", file);
  const cached = async (entry) => (await cache.read(cache.identity(name, entry), contentLimits.fileBytes))?.bytes.toString();
  return { ...state, config, name, file, original, cached };
}

test("CLI 写入自动刷新已缓存原件与 Git，原先导出的离线文件不变", options, async (t) => {
  const { cli, directory, config, name, file, original, cached } = await fixture(t);
  const offline = join(directory, "交付.md");
  await cli("get", name, offline);
  await writeFile(file, "第二版");
  const second = await cli("write-details", name, "--file", file, "--token", original.token);
  assert.equal(await cached(), "第二版");
  assert.equal(await cached("README.md"), undefined);
  assert.equal(existsSync(cacheDirectory(config, name)), false);
  const { repository } = await cli("sync", name);
  const third = await cli("edit", name, "README.md", "--old-text", "第二版", "--new-text", "第三版", "--token", second.token);
  assert.equal(await cached(), "第三版");
  assert.equal(await git(["rev-parse", "HEAD"], repository), third.commit);
  assert.equal(await readFile(join(repository, "README.md"), "utf8"), "第三版");
  assert.equal(await readFile(offline, "utf8"), "原文");
  assert.equal((await cli("sync", name)).changed, false);
});

test("已同步的干净 Git 缓存自动跟进，未缓存的原件不预取", options, async (t) => {
  const { cli, name, file, original, cached } = await fixture(t);
  const { repository } = await cli("sync", name);
  await writeFile(file, "新内容");
  const updated = await cli("write", name, "--body", file, "--token", original.token);
  assert.equal(await git(["rev-parse", "HEAD"], repository), updated.commit);
  assert.equal(await cached(), undefined);
  assert.equal(await cached("README.md"), undefined);
});

test("Git 有本地编辑时保留现场和服务端回执，原件缓存仍更新", options, async (t) => {
  const { cli, directory, name, file, original, cached, application } = await fixture(t);
  await cli("get", name, "README.md", join(directory, "saved"));
  const { repository } = await cli("sync", name);
  const tracked = join(repository, "README.md");
  await writeFile(tracked, "保留我的修改");
  await writeFile(file, "提交内容");
  const result = await cli("put", name, "README.md", file, "--token", original.token, "--fields", "commit");
  assert.equal(result.cacheWarnings[0].target, "Git");
  assert.match(result.cacheWarnings[0].message, /未提交/);
  assert.equal((await cli("stat", name)).commit, result.commit);
  assert.equal((await application.capsules.history(name, { limit: 5 })).total, 2);
  assert.equal(await readFile(tracked, "utf8"), "保留我的修改");
  assert.equal(await git(["rev-parse", "HEAD"], repository), original.commit);
  assert.equal(await cached("README.md"), "提交内容");
});

test("edit 计划刷新成功项，失败的写入不会重试或冒充已刷新", options, async (t) => {
  const { cli, directory, config, name, file, application, cached } = await fixture(t);
  const other = "附录.md";
  await cli("create", other, "--kind", "markdown", "--body", file);
  const manifest = join(directory, "edits.json"), plan = join(directory, "plan.json");
  await writeFile(manifest, JSON.stringify([name, other].map((name) => ({
    name, entry: "README.md", replacements: [{ oldText: "原文", newText: "替换" }],
  }))));
  await cli("edit", "--prepare", manifest, "--out", plan);
  assert.equal(await cached("README.md"), "原文");
  const api = new ApiClient({ ...config, token: "integration-only-token" });
  const put = api.putText.bind(api);
  let writes = 0;
  api.putText = async (...args) => {
    if (++writes === 2) throw Object.assign(new Error("停止"), { status: 409 });
    return put(...args);
  };
  const receipt = await dispatch(parseArguments(["edit", "--plan", plan]), api);
  assert.equal(receipt.exitCode, 1);
  assert.deepEqual(receipt.items.map((row) => row.status), ["applied", "failed"]);
  assert.equal(writes, 2);
  assert.equal(await cached("README.md"), "替换");
  assert.equal((await application.capsules.read(other)).body, "原文");
});

test("put-batch 刷新已有附件，删除和回撤后清除已失效的缓存项", options, async (t) => {
  const { cli, directory, name, file, original, cached } = await fixture(t);
  const entry = "assets/资料.txt";
  const uploaded = await cli("put", name, entry, file, "--token", original.token);
  await cli("get", name, entry, join(directory, "attachment"));
  await cli("get", name, "README.md", join(directory, "saved"));
  await writeFile(file, "新版");
  const batch = join(directory, "files.json");
  await writeFile(batch, JSON.stringify([entry, "README.md"].map((remote) => ({ local: file, remote }))));
  const saved = await cli("put-batch", name, "--file", batch, "--token", uploaded.token);
  assert.equal(await cached(entry), "新版");
  assert.equal(await cached("README.md"), "新版");
  const removed = await cli("remove-entry", name, entry, "--token", saved.token);
  assert.equal(await cached(entry), undefined);
  await cli("revert", name, original.commit, "--token", removed.token);
  assert.equal(await cached("README.md"), "原文");
  assert.equal(await cached(entry), undefined);
});
