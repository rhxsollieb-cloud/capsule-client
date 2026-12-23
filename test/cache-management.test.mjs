import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCache, derivedEntry } from "../src/cache/content-store.mjs";
import { manageCache } from "../src/cache/management.mjs";
import { clientPaths } from "../src/storage/paths.mjs";
import { withClientDatabase } from "../src/storage/database.mjs";
import { performAction } from "../src/ui/actions.mjs";
import { dispatch } from "../src/commands/dispatch.mjs";
import { parseArguments } from "../src/commands/arguments.mjs";

const tag = bytes => '"' + createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex") + '"';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "capsule-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "client"), moveTo = join(root, "另一个缓存 磁盘");
  const config = { home, serverUrl: "https://example.invalid" };
  const cache = new ContentCache(config);
  const id = cache.identity("source.bin");
  const data = Buffer.from("readable");
  const cli = (...args) => dispatch(parseArguments(["cache", ...args]), undefined, { env: { CAPSULE_CLIENT_HOME: home } });
  const ui = (args = {}) => performAction({ config }, { action: "cache", ...args });
  const put = (key = id, bytes = data) => cache.publish(key, bytes, tag(bytes));
  return { root, home, moveTo, config, cache, id, data, cli, ui, put };
}

test("原件缓存默认 100 GB，CLI 和 UI 使用同一预览版本、上限和清空动作", async t => {
  const { home, config, cli, ui, put, cache, id, data } = await fixture(t);
  const before = await cli();
  assert.equal(before.limitBytes, 100_000_000_000);
  for (const dir of ["cache", "skills", "runs", "scopes"]) {
    await mkdir(join(home, dir));
    await writeFile(join(home, dir, "keep"), "user");
  }
  await put();
  await put(id, Buffer.from("short"));
  const preview = await cli("--limit-gb", "0", "--dry-run");
  assert.equal(preview.removeEntries, 1);
  assert.equal(preview.removeBytes, 5);
  assert.equal((await ui()).limitGB, 100);
  await put(cache.identity("second"));
  await assert.rejects(ui({ revision: preview.revision, limitGB: 0 }), { code: "CACHE_CHANGED" });
  const disabled = await ui({ limitGB: 0 });
  assert.equal(disabled.usedBytes, 0);
  assert.equal(await put(), false);
  await cli("--limit-gb", "200");
  assert.equal((await manageCache(config)).limitGB, 200);
  await put();
  const clear = await ui({ clear: true, dryRun: true });
  assert.equal(clear.removeBytes, data.length);
  const result = await cli("--clear", "--revision", String(clear.revision));
  assert.equal(result.entries, 0);
  assert.equal(result.limitGB, 200);
  await assert.rejects(ui({ clear: true, moveTo: home }), /单独选择/);
  await assert.rejects(ui({ limitGB: -1 }), /整数/);
  for (const dir of ["cache", "skills", "runs", "scopes"])
    assert.equal(await readFile(join(home, dir, "keep"), "utf8"), "user");
});

test("CLI 和工作台共用互斥的缓存分类，迁移、清空和旧版媒体统计与总用量一致", async t => {
  const { cli, ui, cache, put, moveTo } = await fixture(t);
  const empty = await cli();
  const thumb = cache.identity("示例素材库", "thumb/示例.JPG");
  await put(thumb, Buffer.alloc(9));
  await put(thumb, Buffer.alloc(2));
  await put(cache.identity("场景.heic"), Buffer.alloc(3));
  await put(cache.identity("教程", "assets/演示.mp4"), Buffer.alloc(4));
  await put(cache.identity("配乐", "素材/伴奏.FLAC", { prefix: "示例", incarnation: "1" }), Buffer.alloc(5));
  await put(cache.identity("脚本.png", "assets/附件.jpg/正文.txt"), Buffer.alloc(6));
  await put(cache.identity("jpg"), Buffer.alloc(7));
  await put(cache.identity("产品.md"), Buffer.alloc(8));
  await put(cache.identity("配置", "settings.JSON"), Buffer.alloc(9));
  await put(cache.identity("资料", "说明.PDF"), Buffer.alloc(10));
  await put(cache.identity("清单.xlsx"), Buffer.alloc(11));
  await put(cache.identity("合同.docx"), Buffer.alloc(12));
  const key = createHash("sha256").update("derived-preview").digest("hex");
  await put({ name: "场景.heic", entry: derivedEntry, key, file: key + ".bin" }, Buffer.alloc(13));
  await put(cache.identity("配置", "derived"), Buffer.alloc(14));
  const expected = {
    image: { entries: 2, usedBytes: 5 },
    video: { entries: 1, usedBytes: 4 },
    audio: { entries: 1, usedBytes: 5 },
  };
  const state = await cli();
  assert.deepEqual(state.mediaByExtension, expected);
  assert.deepEqual(state.byCategory, {
    ...expected,
    text: { entries: 3, usedBytes: 23 },
    document: { entries: 3, usedBytes: 33 },
    derived: { entries: 1, usedBytes: 13 },
    other: { entries: 2, usedBytes: 21 },
  });
  for (const metric of ["entries", "usedBytes"])
    assert.equal(Object.values(state.byCategory).reduce((total, item) => total + item[metric], 0), state[metric]);
  const moved = await ui({ moveTo });
  assert.deepEqual(moved.byCategory, state.byCategory);
  assert.deepEqual(moved.mediaByExtension, expected);
  const preview = await ui({ clear: true, dryRun: true });
  assert.deepEqual(preview.mediaByExtension, expected);
  assert.deepEqual(preview.byCategory, state.byCategory);
  assert.equal(preview.removeBytes, state.usedBytes);
  const cleared = await cli("--clear", "--revision", String(preview.revision));
  assert.deepEqual(cleared.mediaByExtension, empty.mediaByExtension);
  assert.deepEqual(cleared.byCategory, empty.byCategory);
  assert.equal(cleared.entries, 0);
});

test("移动后已有客户端实例和新进程共用位置，可断开重连和迁回，预览无复制", async t => {
  const { root, moveTo, config, cache, id, data, cli, ui, put } = await fixture(t);
  const other = new ContentCache(config);
  const old = cache.files;
  await put();
  const a = (await cache.read(id, 100)).bytes;
  a.fill(0);
  assert.deepEqual((await cache.read(id, 100)).bytes, data);
  const plan = await cli("--move-to", moveTo, "--dry-run");
  assert.equal(plan.moveBytes, data.length);
  await assert.rejects(readdir(moveTo), { code: "ENOENT" });
  const result = await ui({ moveTo, revision: plan.revision });
  assert.equal(result.location, await realpath(moveTo));
  assert.equal(result.retained, 0);
  assert.equal(clientPaths(config).contentCache, result.location);
  assert.deepEqual(await readdir(old), []);
  assert.deepEqual((await other.read(id, 100)).bytes, data);
  assert.deepEqual(await readFile(join(moveTo, "files", id.file)), data);
  const offline = join(root, "disconnected");
  await rename(moveTo, offline);
  assert.equal(await cache.read(id, 100), undefined);
  assert.equal(await put(), false);
  await assert.rejects(ui(), { code: "CACHE_OFFLINE" });
  await rename(offline, moveTo);
  assert.deepEqual((await cache.read(id, 100)).bytes, data);
  assert.equal((await cli("--reset-location")).isDefault, true);
  assert.deepEqual(await readdir(join(moveTo, "files")), []);
  assert.deepEqual((await other.read(id, 100)).bytes, data);
  await cli("--move-to", moveTo);
  await cli("--clear");
  assert.deepEqual(await readdir(join(moveTo, "files")), []);
});

test("拒绝目标混用、链接、目录嵌套与损坏，失败不切换或删除原文件", async t => {
  const { root, home, cache, moveTo, id, put, ui } = await fixture(t);
  await put();
  const outside = join(root, "existing");
  await mkdir(outside);
  await writeFile(join(outside, "note"), "untouched");
  await assert.rejects(ui({ moveTo: outside }), /非空/);
  await assert.rejects(ui({ moveTo: join(home, "cache") }), /独立/);
  await assert.rejects(ui({ moveTo: "relative" }), /绝对目录/);
  await symlink(outside, join(root, "link"), "junction");
  await assert.rejects(ui({ moveTo: join(root, "link") }), { code: "CONTENT_CACHE_INVALID" });
  const bad = join(cache.files, id.file);
  await writeFile(bad, "modified");
  await assert.rejects(ui({ moveTo }), /校验失败/);
  assert.ok((await ui()).isDefault);
  assert.deepEqual(await readdir(join(moveTo, "files")), []);
  assert.equal(await readFile(bad, "utf8"), "modified");
  assert.equal(await readFile(join(outside, "note"), "utf8"), "untouched");
});

test("旧版 SQLite 登记重用并累计容量，超过旧条数限制后按磁盘顺序回收", async t => {
  const { home, cache, cli, data, id } = await fixture(t);
  await cache.prepare();
  const rows = Array.from({ length: 2050 }, (_, i) => cache.identity("x-" + i));
  const digest = createHash("sha256").update(data).digest("hex");
  for (let i = 0; i < rows.length; i += 32)
    await Promise.all(rows.slice(i, i + 32).map(key => writeFile(join(cache.files, key.file), data)));
  await withClientDatabase(home, db => {
    db.exec("CREATE TABLE content_cache(cache_key TEXT PRIMARY KEY, server_url TEXT, name TEXT, entry TEXT, etag TEXT, size INTEGER, sha256 TEXT, file TEXT, last_used INTEGER); BEGIN");
    const insert = db.prepare("INSERT INTO content_cache VALUES(?,?,?,?,?,?,?,?,?)");
    rows.forEach((r, i) => insert.run(r.key, cache.config.serverUrl, r.name, "", tag(data), data.length, digest, r.file, i));
    db.exec("COMMIT");
  });
  assert.equal((await cli()).usedBytes, data.length * rows.length);
  await cache.read(rows[0], 50);
  await cache.publish(id, data, tag(data));
  assert.equal((await cli()).entries, 2051);
  const limited = new ContentCache(cache.config, { fileBytes: 8, totalBytes: 24, entries: 3 });
  await limited.publish(id, data, tag(data));
  assert.equal((await cli()).entries, 3);
  for (const row of [id, rows[0], rows.at(-1)]) assert.deepEqual((await cache.read(row, 50)).bytes, data);
  assert.equal((await cli()).usedBytes, 24);
});

test("目标盘空间预检失败前不创建目录，迁移中的读取不等待也不写入旧目录", async t => {
  const { home, cache, id, moveTo, put, data, ui } = await fixture(t);
  await put();
  const before = await ui();
  await withClientDatabase(home, db => db.prepare("UPDATE content_budget SET used_bytes=?").run(Number.MAX_SAFE_INTEGER));
  await assert.rejects(ui({ moveTo }), /空间不足/);
  await assert.rejects(readdir(moveTo), { code: "ENOENT" });
  await withClientDatabase(home, db => db.prepare("UPDATE content_budget SET used_bytes=?").run(before.usedBytes));
  const { withCacheLock } = await import("../src/cache/lock.mjs");
  await withCacheLock(cache.moving, async () => {
    assert.equal(await cache.read(id, 100), undefined);
    assert.equal(await put(), false);
    await assert.rejects(ui({ clear: true }), /正在迁移/);
  });
  assert.deepEqual((await cache.read(id, 100)).bytes, data);
});

test("低空间仅回收足量冷原件，保留最近使用项和用户设定的配额", async t => {
  const { cache, id, data, put, ui } = await fixture(t);
  const { relievePressure } = await import("../src/cache/content-budget.mjs");
  const cold = cache.identity("cold.bin");
  await put();
  await put(cold);
  await cache.read(id, 100);
  const policy = await ui();
  assert.ok(policy.reserveBytes > 0 && policy.reserveBytes <= 10e9);
  const trim = freeBytes => cache.index(db =>
    relievePressure(db, { freeBytes, reserveBytes: 100 }, row => cache.remove(row)));
  await trim(100);
  assert.equal((await ui()).entries, 2);
  await trim(100 - data.length);
  assert.equal((await ui()).entries, 1);
  assert.equal((await ui()).limitGB, 100);
  assert.equal(await cache.read(cold, 100), undefined);
  assert.deepEqual((await cache.read(id, 100)).bytes, data);
});
