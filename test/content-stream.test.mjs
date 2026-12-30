import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, open, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCache, contentLimits } from "../src/cache/content-store.mjs";
import { withCachedStream } from "../src/cache/content-stream.mjs";
import { manageCache } from "../src/cache/management.mjs";

const large = 17 * 1024 * 1024 + 7;
function sample(size, salt = 1) {
  const chunk = Buffer.alloc(128 * 1024, salt);
  const digest = createHash("sha256");
  const git = createHash("sha1").update(`blob ${size}\0`);
  for (let offset = 0; offset < size; offset += chunk.length) {
    chunk.writeUInt32BE(offset);
    const slice = chunk.subarray(0, size - offset);
    digest.update(slice);
    git.update(slice);
  }
  const sha256 = digest.digest("hex"), etag = '"' + git.digest("hex") + '"';
  const response = (headers = {}) => {
    let offset = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (offset === size) return controller.close();
        const bytes = Buffer.from(chunk);
        bytes.writeUInt32BE(offset);
        controller.enqueue(bytes.subarray(0, size - offset));
        offset += bytes.length;
        if (offset > size) offset = size;
      },
    });
    return new Response(body, { headers: { "Content-Length": String(size), ETag: etag, ...headers } });
  };
  return { sha256, etag, response, size };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "cached-stream-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { home: join(root, "client"), serverUrl: "https://test.invalid" };
  const cache = new ContentCache(config);
  const identity = cache.identity("商品", "assets/视频.mp4");
  return { root, config, cache, identity };
}

async function checksum(response) {
  const digest = createHash("sha256");
  let length = 0;
  for await (const chunk of response.body) {
    digest.update(chunk);
    length += chunk.byteLength;
  }
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Length"), String(length));
  return digest.digest("hex");
}

test("超过 16 MiB 先校验再流式消费，跨实例和迁移复用，损坏重取，清空和普通缓冲读保持边界", async t => {
  const { root, config, cache, identity } = await fixture(t);
  const item = sample(large);
  const load = t.mock.fn(async () => {
    // A transfer must not hold the global index lock.
    await manageCache(config);
    return item.response();
  });
  const read = () => withCachedStream(new ContentCache(config), identity, { sha256: item.sha256, load }, checksum);
  assert.deepEqual(await Promise.all([read(), read()]), [item.sha256, item.sha256]);
  assert.equal(load.mock.callCount(), 1);
  const lock = t.mock.method(cache, "entry");
  assert.equal(await withCachedStream(cache, identity, { sha256: item.sha256, load }, checksum), item.sha256);
  assert.equal(lock.mock.callCount(), 0);
  assert.equal(await cache.read(identity, large), undefined);
  assert.equal(contentLimits.fileBytes, 16 * 1024 * 1024);
  const moved = await manageCache(config, { moveTo: join(root, "relocated") });
  assert.equal(moved.usedBytes, large);
  assert.deepEqual(moved.byCategory.video, { entries: 1, usedBytes: large });
  assert.equal(await read(), item.sha256);
  assert.equal(load.mock.callCount(), 1);
  const file = await open(join(moved.location, "files", identity.file), "r+");
  try { await file.write(Buffer.from("changed"), 0, 7, 4096); }
  finally { await file.close(); }
  assert.equal(await read(), item.sha256);
  assert.equal(load.mock.callCount(), 2);
  assert.equal((await manageCache(config, { clear: true })).removeBytes, large);
  assert.equal(await read(), item.sha256);
  assert.equal(load.mock.callCount(), 3);
});

test("旧缓冲缓存可按原件摘要复用，短期热点不重复拿条目锁，更新后不返回旧内容", async t => {
  const { cache, identity } = await fixture(t);
  const item = sample(526);
  const bytes = Buffer.from(await item.response().arrayBuffer());
  await cache.publish(identity, bytes, item.etag, { commit: "previous" });
  const next = sample(526, 2);
  const load = t.mock.fn(() => next.response());
  const entry = t.mock.method(cache, "entry");
  assert.equal(await withCachedStream(cache, identity, { sha256: item.sha256, commit: "current", load }, async response => {
    assert.equal(response.headers.get("X-Capsule-Commit"), "current");
    return checksum(response);
  }), item.sha256);
  assert.equal(entry.mock.callCount(), 0);
  assert.equal(load.mock.callCount(), 0);
  assert.equal(await withCachedStream(cache, identity, { sha256: next.sha256, load }, checksum), next.sha256);
  assert.equal(load.mock.callCount(), 1);
  assert.deepEqual((await cache.read(identity, 1024)).bytes, Buffer.from(await next.response().arrayBuffer()));
});

test("流式和缓冲内容共用 LRU，超过总预算的文件仅本次交付", async t => {
  const { config, identity } = await fixture(t);
  const first = sample(5 * 1024 * 1024), second = sample(first.size + 1);
  const cache = new ContentCache(config, { ...contentLimits, fileBytes: 4 * 1024 * 1024, totalBytes: first.size });
  const small = cache.identity("小图.png");
  const item = sample(80);
  await cache.publish(small, Buffer.from(await item.response().arrayBuffer()), item.etag);
  const read = source => withCachedStream(cache, identity, { sha256: source.sha256, load: source.response }, checksum);
  assert.equal(await read(first), first.sha256);
  assert.equal(await cache.read(small, 80), undefined);
  assert.equal(await read(second), second.sha256);
  assert.equal((await manageCache(config)).usedBytes, first.size);
  const consume = t.mock.fn(() => { throw new Error("消费中断"); });
  await assert.rejects(withCachedStream(cache, identity, { sha256: second.sha256, load: second.response }, consume), /消费中断/);
  assert.equal(consume.mock.callCount(), 1);
  assert.equal(await withCachedStream(cache, identity, { sha256: first.sha256, load: assert.fail }, checksum), first.sha256);
});

test("禁用缓存或缓存盘离线仍须先校验，消费或网络失败不能遗留临时文件", async t => {
  const { root, config, cache, identity } = await fixture(t);
  const item = sample(5 * 1024 * 1024);
  const consume = t.mock.fn(checksum);
  const read = (headers = {}, sha256 = item.sha256) =>
    withCachedStream(cache, identity, { sha256, load: () => item.response(headers) }, consume);
  await assert.rejects(read({}, "0".repeat(64)), { code: "CONTENT_INTEGRITY" });
  await assert.rejects(read({ "Content-Length": item.size - 1 }), { code: "CONTENT_INTEGRITY" });
  await assert.rejects(read({ "Content-Length": contentLimits.streamBytes + 1 }), { code: "CONTENT_TOO_LARGE" });
  assert.equal(consume.mock.callCount(), 0);
  assert.ok(!(await readdir(cache.root)).some(path => path.startsWith(".capsule-stream-")));
  await manageCache(config, { limitGB: 0 });
  await assert.rejects(read({ ETag: '"' + "a".repeat(40) + '"' }), { code: "CONTENT_INTEGRITY" });
  assert.equal(consume.mock.callCount(), 0);
  assert.equal(await read(), item.sha256);
  assert.equal((await manageCache(config)).entries, 0);
  await manageCache(config, { limitGB: 1 });
  const moveTo = join(root, "external");
  await manageCache(config, { moveTo });
  await rename(moveTo, join(root, "unmounted"));
  await assert.rejects(read({}, "1".repeat(64)), { code: "CONTENT_INTEGRITY" });
  assert.equal(await read(), item.sha256);
  assert.equal(consume.mock.callCount(), 2);
});

test("取消超大原件下载立即停止上游，不发布缓存或调用消费函数", { timeout: 5000 }, async t => {
  const { config, cache, identity } = await fixture(t);
  const controller = new AbortController();
  const item = sample(large);
  const started = Promise.withResolvers();
  let cancelled = false;
  const load = () => new Response(new ReadableStream({
    pull() { started.resolve(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }), { headers: { "Content-Length": large, ETag: item.etag } });
  const consume = t.mock.fn();
  const task = withCachedStream(cache, identity, { sha256: item.sha256, signal: controller.signal, load }, consume);
  await started.promise;
  controller.abort();
  await assert.rejects(task, { name: "AbortError" });
  assert.ok(cancelled);
  assert.equal(consume.mock.callCount(), 0);
  assert.equal((await manageCache(config)).entries, 0);
  assert.ok(!(await readdir(cache.root)).some(path => path.startsWith(".capsule-stream-")));
});

test("按版本取回大工程逐次 HEAD，复用已校验原件，撤权、换版或伪造内容不返回", async t => {
  const { config } = await fixture(t);
  const { readCachedOriginal } = await import("../src/skills/stream.mjs");
  let item = sample(large), commit = "a".repeat(40), token = "current", denied = false;
  let heads = 0, gets = 0, body = item;
  const api = {
    config, path: () => "project",
    async response(path, init) {
      const headers = { "X-Capsule-Commit": commit, "X-Capsule-Token": token, ETag: item.etag };
      if (init.method === "HEAD") {
        heads++;
        if (denied) throw Object.assign(Error("denied"), { status: 403 });
        return new Response(null, { headers });
      }
      gets++;
      assert.equal(init.headers["If-Match"], item.etag);
      return body.response(headers);
    },
  };
  const read = (expectedToken = token) => readCachedOriginal(api, "拍摄", "assets/project.blend", { expectedToken },
    async (response, { cacheHit }) => {
      assert.equal(response.headers.get("X-Capsule-Token"), token);
      assert.equal(response.headers.get("X-Capsule-Commit"), commit);
      assert.equal(await checksum(response), item.sha256);
      return cacheHit;
    });
  assert.deepEqual(await Promise.all([read(), read()]).then(items => items.sort()), [false, true]);
  assert.equal(gets, 1);
  denied = true;
  await assert.rejects(read(), { status: 403 });
  denied = false;
  token = "updated";
  commit = "b".repeat(40);
  await assert.rejects(read("current"), { code: "CONTENT_VERSION_CHANGED" });
  assert.equal(await read(), true);
  item = sample(large, 2);
  await assert.rejects(read(), { code: "CONTENT_INTEGRITY" });
  body = item;
  assert.equal(await read(), false);
  assert.equal(await read(), true);
  assert.deepEqual([heads, gets], [8, 3]);
});
