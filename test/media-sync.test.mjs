import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { revalidatedContent } from "../src/cache/content.mjs";
import { cacheDirectory, synchronize } from "../src/cache/sync.mjs";
import { runCapsule } from "../src/runtime/run.mjs";
import { prepareSkillWorkspace, verifySkillWorkspace } from "../src/skills/workspace.mjs";
import { withClientDatabase } from "../src/storage/database.mjs";
import { git } from "../src/system/process.mjs";
import { repositoryFixture } from "./fixture.mjs";

function reference(bytes) {
  const oid = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { bytes, oid, ref: Buffer.from(`\0capsule-media-v1 ${sha256} ${oid} ${bytes.length}\n`) };
}

async function fixture(t, kind = "markdown") {
  const { api, repository, record } = await repositoryFixture(t, "test");
  const path = kind === "markdown" ? "assets/图 01.jpg" : kind === "database" ? "media/图.png" : "原件.mp4";
  const info = { media: true, downloads: 0, bundles: [], path };
  record.name = kind === "markdown" ? "课程.md" : kind === "database" ? "数据库" : path;
  record.kind = kind;
  if (kind === "code") {
    await writeFile(join(repository, "main.mjs"),
      "import { readFileSync } from 'node:fs'; console.log(readFileSync('原件.mp4').toString('hex'));");
  } else {
    delete record.runtime;
    for (const file of ["SKILL.md", "scripts", "main.mjs"]) await rm(join(repository, file), { recursive: true });
  }
  if (kind === "database") {
    await mkdir(join(repository, "media"));
    await writeFile(join(repository, "data.sqlite"), "database fixture");
  }
  if (kind === "markdown") await mkdir(join(repository, "assets"));
  info.update = async (body, bytes) => {
    if (kind === "markdown") await writeFile(join(repository, "README.md"), body);
    if (bytes) {
      info.original = reference(bytes);
      await writeFile(join(repository, path), info.media ? info.original.ref : bytes);
    }
    await git(["add", "."], repository);
    await git(["commit", "-m", "content"], repository);
    record.commit = await git(["rev-parse", "HEAD"], repository);
  };
  await info.update("first", Buffer.from([0, 1, 255, 2]));
  api.config.serverUrl = "http://127.0.0.1:5184";
  const get = api.download;
  const client = new ApiClient(api.config, async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    assert.ok(pathname.endsWith("/content"));
    assert.equal(searchParams.get("entry"), path);
    const tag = '"' + info.original.oid + '"';
    if (options.method !== "HEAD") {
      info.downloads++;
      assert.equal(options.headers.get("If-Match"), tag);
    }
    return new Response(options.method === "HEAD" ? null : info.override ?? info.original.bytes, { headers: {
      ETag: tag, "Content-Length": String(info.original.bytes.length), "X-Capsule-Commit": info.commit ?? record.commit,
    } });
  });
  api.response = client.response.bind(client);
  api.path = client.path.bind(client);
  api.download = async (url, file, options) => {
    if (!url.includes("/bundle?")) return client.download(url, file, options);
    const query = Object.fromEntries(new URL(url, api.config.serverUrl).searchParams);
    info.bundles.push(query);
    if (info.media && query.media !== "1")
      throw Object.assign(new Error("media"), { code: "MEDIA_SYNC_REQUIRED", status: 409 });
    return get({ query }, file);
  };
  return { api, info, record, repository };
}

test("媒体同步协商精确提交，Git 保持干净，原件可复用且正文变化不重传媒体", async (t) => {
  const { api, info, record } = await fixture(t);
  const first = await synchronize(api, record.name);
  assert.deepEqual(info.bundles, [{ commit: record.commit }, { commit: record.commit, media: "1" }]);
  assert.equal(await git(["status", "--porcelain"], first.repository), "");
  assert.deepEqual(await readFile(join(first.repository, info.path)), info.original.ref);
  assert.deepEqual(await readFile(join(first.originals, info.path)), info.original.bytes);
  const { response, cacheHit } = await revalidatedContent(api, record.name, info.path, {
    signal: AbortSignal.timeout(5000), allowStreaming: true,
  });
  assert.equal(cacheHit, true);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), info.original.bytes);
  assert.equal((await synchronize(api, record.name)).changed, false);
  await info.update("second");
  const next = await synchronize(api, record.name);
  assert.equal(info.bundles.at(-1).base, first.commit);
  assert.equal(await readFile(join(next.originals, "README.md"), "utf8"), "second");
  assert.equal(info.downloads, 1);
  info.media = false;
  await info.update("third", Buffer.from("small"));
  const normal = await synchronize(api, record.name);
  assert.equal(normal.originals, undefined);
  assert.equal(existsSync(first.originals), false);
  assert.equal(await readFile(join(normal.repository, info.path), "utf8"), "small");
});

test("单文件媒体错误版本、错误哈希及 SQLite 发布失败都不覆盖原件及旧 HEAD", async (t) => {
  const { api, info, record } = await fixture(t, "video");
  const first = await synchronize(api, record.name);
  const before = info.original;
  await info.update("", Buffer.from("updated"));
  info.commit = first.commit;
  await assert.rejects(synchronize(api, record.name), /版本或大小/);
  info.commit = undefined;
  info.override = Buffer.from("corrupt");
  await assert.rejects(synchronize(api, record.name), /哈希或大小/);
  info.override = undefined;
  const run = (sql) => withClientDatabase(api.config.home, (db) => db.exec(sql));
  await run("CREATE TRIGGER deny_update BEFORE UPDATE ON cache_heads BEGIN SELECT RAISE(ABORT,'denied'); END");
  await assert.rejects(synchronize(api, record.name), /denied/);
  assert.equal(await git(["rev-parse", "HEAD"], first.repository), first.commit);
  assert.deepEqual(await readFile(join(first.originals, record.name)), before.bytes);
  await run("DROP TRIGGER deny_update");
  const next = await synchronize(api, record.name);
  assert.deepEqual(await readFile(join(next.originals, record.name)), info.original.bytes);
  assert.equal(info.bundles.length, 4);
});

test("原件缓存不覆盖草稿、未跟踪文件或符号链接，初次校验失败无半成品", async (t) => {
  const { api, info, record } = await fixture(t);
  info.override = Buffer.alloc(4);
  await assert.rejects(synchronize(api, record.name), /哈希或大小/);
  assert.deepEqual(await readdir(cacheDirectory(api.config, record.name)), []);
  info.override = undefined;
  const first = await synchronize(api, record.name);
  const original = join(first.originals, info.path);
  const draft = join(first.originals, "draft");
  await writeFile(draft, "local");
  await assert.rejects(synchronize(api, record.name), /未提交改动/);
  await rm(draft);
  await writeFile(original, "edit");
  await info.update("next");
  await assert.rejects(synchronize(api, record.name), /未提交改动/);
  assert.equal(await readFile(original, "utf8"), "edit");
  if (process.platform !== "win32") {
    await rm(original);
    await symlink(join(first.repository, info.path), original);
    await assert.rejects(synchronize(api, record.name), /未提交改动/);
  }
});

test("服务端历史重建后全量包可发布到已有缓存，旧 Git 版本保留，最后一个附件删除后仍可同步", async (t) => {
  const { api, info, record, repository } = await fixture(t);
  info.media = false;
  await info.update("old", Buffer.from("legacy media"));
  const previous = await synchronize(api, record.name);
  await git(["checkout", "--orphan", "migrated"], repository);
  info.media = true;
  await info.update("migrated", Buffer.from("remote media"));
  const next = await synchronize(api, record.name);
  assert.equal(next.repository, previous.repository);
  assert.equal(await git(["show", previous.commit + ":" + info.path], next.repository), "legacy media");
  assert.equal(await git(["rev-parse", "refs/capsule-cache/" + previous.commit], next.repository), previous.commit);
  assert.deepEqual(await readFile(join(next.originals, info.path)), info.original.bytes);
  assert.equal(info.downloads, 1, "同尺寸不同内容仍从原件接口下载");
  await rm(join(repository, info.path));
  await info.update("no media");
  const last = await synchronize(api, record.name);
  assert.deepEqual(await readdir(last.originals), ["README.md"]);
});

test("旧仓库迁移时首轮从本机复用相同原件，下载次数为零", async (t) => {
  const { api, info, record, repository } = await fixture(t);
  const bytes = Buffer.alloc(1024 * 1024, 0xe3);
  info.media = false;
  await info.update("old", bytes);
  const old = await synchronize(api, record.name);
  await git(["checkout", "--orphan", "migrated"], repository);
  info.media = true;
  await info.update("new", bytes);
  const next = await synchronize(api, record.name);
  assert.equal(info.downloads, 0);
  assert.equal(await readFile(join(next.originals, "README.md"), "utf8"), "new");
  assert.deepEqual(await readFile(join(next.originals, info.path)), bytes);
  assert.deepEqual(await readFile(join(next.repository, info.path)), info.original.ref);
  assert.equal(await git(["rev-parse", "refs/capsule-cache/" + old.commit], next.repository), old.commit);
});

test("旧仓库媒体迁移拒绝 SHA-256 不匹配的引用，恢复原 HEAD 与原件", async (t) => {
  const { api, info, record, repository } = await fixture(t, "image");
  const bytes = Buffer.from("old bytes");
  info.media = false;
  await info.update("", bytes);
  const old = await synchronize(api, record.name);
  info.media = true;
  const bad = info.original.ref.toString().replace(/[a-f0-9]{64}/u, "0".repeat(64));
  await writeFile(join(repository, info.path), bad);
  await info.update("");
  await assert.rejects(synchronize(api, record.name), /哈希或大小/);
  assert.equal(info.downloads, 0);
  assert.equal(await git(["rev-parse", "HEAD"], old.repository), old.commit);
  assert.deepEqual(await readFile(join(old.repository, info.path)), bytes);
  assert.equal(existsSync(join(cacheDirectory(api.config, record.name), "originals")), false);
});

test("数据库原件目录保留 data.sqlite 与 media 层级", async (t) => {
  const { api, info, record } = await fixture(t, "database");
  const synced = await synchronize(api, record.name);
  assert.equal(await readFile(join(synced.originals, "data.sqlite"), "utf8"), "database fixture");
  assert.deepEqual(await readFile(join(synced.originals, info.path)), info.original.bytes);
});

test("代码执行与注册按选定提交使用已验证原件，新版本不会破坏旧版本 Skill", async (t) => {
  const { api, info, record } = await fixture(t, "code");
  const old = await synchronize(api, record.name);
  const oldBytes = info.original.bytes;
  await info.update("", Buffer.from("updated"));
  const result = await runCapsule(api, record.name);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.trim(), info.original.bytes.toString("hex"));
  const skill = await prepareSkillWorkspace(api.config, old);
  assert.deepEqual(await readFile(join(skill.work, info.path)), oldBytes);
  assert.equal(await git(["status", "--porcelain"], skill.snapshot), "");
  await verifySkillWorkspace(skill);
  await writeFile(join(skill.work, info.path), "edit");
  await assert.rejects(verifySkillWorkspace(skill), /受管代码有修改/);
});

test("待转换的旧代码胶囊缺少 SKILL.md 时仍可同步完整原件，运行保持入口校验", async t => {
  const { api, record, repository, info } = await fixture(t, "code");
  await rm(join(repository, "SKILL.md"));
  await info.update("", Buffer.from("legacy"));
  const synced = await synchronize(api, record.name);
  assert.deepEqual(await readFile(join(synced.originals, info.path)), info.original.bytes);
  await assert.rejects(runCapsule(api, record.name), /缺少SKILL.md/u);
});
