import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { revalidatedContent } from "../src/cache/content.mjs";
import { manageCache } from "../src/cache/management.mjs";
import { saveCachedVersion } from "../src/cache/metadata.mjs";
import { cacheDirectory } from "../src/cache/sync.mjs";
import { withSkillContentStream } from "../src/cli.mjs";
import { importDirectory } from "../src/operations/import.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const options = { skip: missingServer, timeout: 90_000 };
const name = "示例工程", entry = "assets/main.blend";
const size = 17 * 1024 ** 2 + 3;

async function fixture(t) {
  const { application, directory, clientHome, cli } = await serverFixture(t);
  const previous = process.env;
  process.env = Object.fromEntries(Object.entries(previous).filter(([k]) => !k.startsWith("CAPSULE_")));
  t.after(() => { process.env = previous; });
  const config = { home: clientHome, serverUrl: application.url, token: "integration-only-token" };
  Object.assign(process.env, { CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome,
    CAPSULE_SERVER_URL: application.url, CAPSULE_TOKEN: config.token });
  const api = new ApiClient(config);
  const transfers = [];
  application.server.on("request", (req, res) => {
    const url = new URL(req.url, application.url);
    if (req.method === "GET" && url.pathname.endsWith("/content"))
      res.on("finish", () => {
        if (res.statusCode === 200 || res.statusCode === 206)
          transfers.push([url.searchParams.get("entry"), Number(res.getHeader("Content-Length"))]);
      });
  });
  const source = join(directory, "source");
  await mkdir(join(source, "assets"), { recursive: true });
  await writeFile(join(source, "说明.md"), "# 工程");
  const file = join(source, entry);
  const bytes = Buffer.alloc(size, 7);
  await writeFile(file, bytes);
  const cap = await importDirectory(api, { directory: source, name, kind: "files" });
  assert.equal(cap.cacheWarnings, undefined);
  const clear = () => manageCache(config, { clear: true });
  return { api, directory, cli, cap, clear, transfers, file, bytes };
}

test("整目录导入和单件上传可直接复用，Skill 工作副本独立，CLI 跨进程不重传", options, async t => {
  const { api, directory, cli, cap, transfers, file, bytes } = await fixture(t);
  await writeFile(file, "制作草稿已改变");
  const copy = join(directory, "session.blend");
  const use = (token, fn) => withSkillContentStream(name, entry, { expectedToken: token }, fn);
  await use(cap.token, async (_, stats) => {
    assert.equal(stats.source, "cache");
    assert.equal((await stats.copyTo(copy)).size, size);
    await assert.rejects(stats.copyTo(copy), { code: "EEXIST" });
  });
  assert.deepEqual(await readFile(copy), bytes);
  await writeFile(copy, "编辑副本");
  const exported = join(directory, "exported.blend");
  await cli("get", name, entry, exported);
  assert.deepEqual(await readFile(exported), bytes);
  const updated = Buffer.alloc(size, 9);
  await writeFile(file, updated);
  const saved = await api.upload(name, entry, file, cap.token);
  await assert.rejects(use(cap.token, assert.fail), { code: "CONTENT_VERSION_CHANGED" });
  await use(saved.token, async (r, stats) => {
    assert.equal(stats.cacheHit, true);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), updated);
  });
  assert.deepEqual(transfers, []);
});

test("已同步原件进入共享缓存，脏工作树保持原样，只有缺失版从服务端下载", options, async t => {
  const { api, cap, clear, bytes, transfers } = await fixture(t);
  const repo = join(cacheDirectory(api.config, name), "repository");
  await mkdir(join(repo, "assets"), { recursive: true });
  const file = join(repo, entry);
  await writeFile(file, bytes);
  await saveCachedVersion(api.config, cap, repo);
  await clear();
  const read = () => withSkillContentStream(name, entry, {}, async (r, { source }) => {
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);
    return source;
  });
  assert.equal(await read(), "checkout");
  await writeFile(file, Buffer.alloc(size, 3));
  assert.equal(await read(), "cache");
  assert.deepEqual(transfers, []);
  await clear();
  assert.equal(await read(), "network");
  assert.deepEqual(transfers, [[entry, size]]);
  assert.deepEqual(await readFile(file), Buffer.alloc(size, 3));
});

test("普通大文件下载和多个 Skill 并发冷读合并，其他 Cap 核权后能复用同一文件", options, async t => {
  const { api, cap, clear, transfers, bytes, file } = await fixture(t);
  const second = await api.json("/api/capsules", "POST", { name: "另一个工程", kind: "files" });
  const other = await api.upload(second.name, "assets/copy.blend", file, second.token);
  await clear();
  const verify = async response => assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  const generic = () => revalidatedContent(api, name, entry, { allowStreaming: true }).then(r => verify(r.response));
  const skill = () => withSkillContentStream(name, entry, { expectedToken: cap.token }, verify);
  await Promise.all([generic(), skill(), skill()]);
  assert.deepEqual(transfers, [[entry, size]]);
  await withSkillContentStream(second.name, "assets/copy.blend", { expectedToken: other.token }, async (response, stats) => {
    assert.equal(stats.cacheHit, true);
    await verify(response);
  });
  assert.deepEqual(transfers, [[entry, size]]);
  await clear();
  transfers.length = 0;
  await generic();
  await skill();
  assert.deepEqual(transfers, [[entry, size]]);
});

test("指定的历史制作文件要与授权原件完全相符，错版不登记且进度反映实际传输", options, async t => {
  const { clear, file, bytes, transfers, cap } = await fixture(t);
  const progress = [];
  const read = () => withSkillContentStream(name, entry, {
    expectedToken: cap.token, localFile: file, onProgress: event => progress.push(event),
  }, async (response, stats) => {
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    return stats.source;
  });
  await clear();
  assert.equal(await read(), "local");
  assert.equal(await read(), "cache");
  assert.equal(progress.some(step => step.phase === "download"), false);
  assert.deepEqual(transfers, []);
  await clear();
  await writeFile(file, Buffer.alloc(size, 123));
  assert.equal(await read(), "network");
  assert.equal(progress.filter(x => x.phase === "download").at(-1).received, size);
  assert.deepEqual(transfers, [[entry, size]]);
  assert.equal(await read(), "cache");
  assert.deepEqual(await readFile(file), Buffer.alloc(size, 123));
});
