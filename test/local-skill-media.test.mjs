import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { findCachedVersion } from "../src/cache/metadata.mjs";
import { cacheDirectory, synchronize } from "../src/cache/sync.mjs";
import { runCapsule } from "../src/runtime/run.mjs";
import { prepareSkillWorkspace, verifySkillWorkspace } from "../src/skills/workspace.mjs";
import { git } from "../src/system/process.mjs";
import { repositoryFixture } from "./fixture.mjs";

const bytes = Buffer.from("mock cloud audio");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const oid = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
const pointer = Buffer.from("\0capsule-media-v1 " + sha256 + " " + oid + " " + bytes.length + "\n");
const declaration = 'metadata:\n  capsule-media: "lazy-v1"';
const source = `
import { readFileSync } from "node:fs";
console.log(JSON.stringify({
  name: process.env.CAPSULE_SKILL_NAME,
  commit: process.env.CAPSULE_SKILL_COMMIT,
  reference: readFileSync("assets/sample.wav", "base64"),
}));
`;

// Use the real ApiClient, HTTP status mapping, Git bundles, cache and run snapshot.
// Every request terminates in the fixture's fetcher. No service or source media is needed.
async function fixture(t) {
  const { api: local, record, repository, directory, update } = await repositoryFixture(t, "console.log('plain');\n");
  const calls = [], path = "/api/capsules/" + encodeURIComponent(record.name);
  const state = { cloud: false, code: "MEDIA_SYNC_REQUIRED", status: 409 };
  const api = new ApiClient({ ...local.config, serverUrl: "http://127.0.0.1:5184" }, async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const query = Object.fromEntries(searchParams);
    calls.push({ pathname, method: init.method, query });
    if (pathname === path) return Response.json(record);
    if (pathname === path + "/content") {
      assert.equal(query.entry, "assets/sample.wav");
      assert.equal(init.headers.get("If-Match"), '"' + oid + '"');
      return new Response(bytes, { headers: {
        ETag: '"' + oid + '"', "X-Capsule-Commit": record.commit, "Content-Length": String(bytes.length),
      } });
    }
    if (pathname !== path + "/bundle") return Response.json({ error: "unexpected request" }, { status: 404 });
    if (state.cloud && query.media !== "1")
      return Response.json({ error: "cloud media", code: state.code }, { status: state.status });
    return new Response(state.bundle, { headers: { "Content-Type": "application/octet-stream" } });
  });
  async function bundle(base) {
    const file = join(directory, record.commit + ".bundle");
    await git(["bundle", "create", file, "refs/heads/main", ...(base ? ["^" + base] : [])], repository);
    state.bundle = await readFile(file);
  }
  async function cloud(metadata, base, prefix = "") {
    await mkdir(join(repository, "assets"), { recursive: true });
    await writeFile(join(repository, "assets", "sample.wav"), pointer);
    await writeFile(join(repository, "SKILL.md"),
      prefix + "---\nname: test-tool\ndescription: Local media test.\n" + metadata + "\n---\n\n# Example\n" + declaration + "\n");
    await update(source + "// version " + record.commit + "\n");
    await bundle(base);
    state.cloud = true;
    return record.commit;
  }
  function transfers() {
    assert.ok(calls.every(call => call.method === "GET" && [path, path + "/bundle"].includes(call.pathname)),
      "同步和运行只允许查询版本与下载代码包");
    return calls.filter(call => call.pathname === path + "/bundle").map(call => call.query);
  }
  return { api, record, calls, state, bundle, cloud, transfers };
}

test("显式 lazy-v1 的冷启动和增量同步只下载精确代码包，运行得到真实身份和原样引用", async t => {
  const { api, record, calls, cloud, transfers } = await fixture(t);
  let base;
  for (const metadata of [declaration, "metadata: { capsule-media: lazy-v1 }"]) {
    const commit = await cloud(metadata, base);
    const query = base ? { commit, base } : { commit };
    const result = await runCapsule(api, record.name);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.commit, commit);
    assert.deepEqual(JSON.parse(result.stdout), {
      name: record.name, commit, reference: pointer.toString("base64"),
    });
    const synced = await synchronize(api, record.name);
    assert.equal(synced.changed, false);
    assert.deepEqual(await readFile(join(synced.repository, "assets", "sample.wav")), pointer);
    assert.equal(await git(["status", "--porcelain"], synced.repository), "");
    assert.deepEqual(transfers(), [query, { ...query, media: "1" }]);
    calls.length = 0;
    base = commit;
  }
});

test("正文声明无效，完整与按需版本间切换时运行和历史工作区各自保持原件或引用", async t => {
  const { api, record, calls, cloud } = await fixture(t);
  const full = await cloud("");
  const complete = await synchronize(api, record.name);
  assert.deepEqual(await readFile(join(complete.originals, "assets/sample.wav")), bytes);
  const lazy = await cloud(declaration, full);
  const deferred = await synchronize(api, record.name);
  assert.equal(deferred.originals, undefined);
  const previous = await prepareSkillWorkspace(api.config, complete);
  assert.deepEqual(await readFile(join(previous.work, "assets/sample.wav")), bytes);
  record.commit = full;
  const result = await runCapsule(api, record.name);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    name: record.name, commit: full, reference: bytes.toString("base64"),
  });
  const workspace = await prepareSkillWorkspace(api.config, deferred);
  assert.equal(workspace.commit, lazy);
  assert.deepEqual(await readFile(join(workspace.work, "assets/sample.wav")), pointer);
  await verifySkillWorkspace(workspace);
  await writeFile(join(workspace.work, "assets/sample.wav"), bytes);
  await assert.rejects(verifySkillWorkspace(workspace), /受管代码有修改/u);
  assert.equal(calls.filter(call => call.pathname.endsWith("/content")).length, 1);
  assert.equal(calls.filter(call => call.pathname.endsWith("/bundle")).length, 4);
});

test("同步原样解析 SKILL.md，前导空行不能被 Git 输出处理吞掉", async t => {
  const { api, record, cloud, transfers } = await fixture(t);
  const commit = await cloud(declaration, undefined, "\n");
  await assert.rejects(synchronize(api, record.name), /frontmatter/u);
  assert.deepEqual(transfers(), [{ commit }, { commit, media: "1" }]);
  assert.equal(existsSync(join(cacheDirectory(api.config, record.name), "repository")), false);
  assert.equal(await findCachedVersion(api.config, record.name, commit), null);
});

test("拒绝未支持的声明后重复运行仍须拒绝，不会因本机已有 Git 对象绕过校验", async t => {
  const { api, record, calls, bundle, cloud, transfers } = await fixture(t);
  await bundle();
  const original = await synchronize(api, record.name);
  const base = original.commit;
  const commit = await cloud("metadata:\n  capsule-media: lazy-v2", base);
  for (let attempt = 0; attempt < 2; attempt++) {
    calls.length = 0;
    await assert.rejects(runCapsule(api, record.name), { code: "MEDIA_SYNC_REQUIRED", status: 409 });
    assert.deepEqual(transfers(), [{ commit, base }, { commit, base, media: "1" }]);
    assert.equal(await git(["rev-parse", "HEAD"], original.repository), base);
    assert.equal(await git(["status", "--porcelain"], original.repository), "");
    assert.equal(await readFile(join(original.repository, "main.mjs"), "utf8"), "console.log('plain');\n");
    assert.equal(await findCachedVersion(api.config, record.name, commit), null);
    assert.equal((await findCachedVersion(api.config, record.name, base)).commit, base);
    assert.equal(existsSync(join(api.config.home, "runs")), false);
  }
});

test("云附件包不匹配服务端提交时拒绝，未知类型、其他冲突与权限错误不切换协议", async t => {
  const { api, record, calls, state, cloud, transfers } = await fixture(t);
  await cloud(declaration);
  const commit = "f".repeat(40);
  record.commit = commit;
  await assert.rejects(synchronize(api, record.name), /精确提交|指定.*提交/u);
  assert.deepEqual(transfers(), [{ commit }, { commit, media: "1" }]);
  for (const [kind, status, code] of [
    ["unknown", 409, "MEDIA_SYNC_REQUIRED"], ["code", 409, "VERSION_CONFLICT"], ["code", 403, "MEDIA_SYNC_REQUIRED"],
  ]) {
    calls.length = 0;
    record.kind = kind;
    Object.assign(state, { status, code });
    await assert.rejects(synchronize(api, record.name), { status, code });
    assert.deepEqual(transfers(), [{ commit }]);
  }
  assert.equal(existsSync(join(cacheDirectory(api.config, record.name), "repository")), false);
});
