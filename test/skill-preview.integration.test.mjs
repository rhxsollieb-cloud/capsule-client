import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createSkillPreviewSession, withSkillContentStream } from "../src/cli.mjs";
import { createSkillClient } from "../src/skills/sdk.mjs";
import { ConnectionStore } from "../src/connection/store.mjs";
import { createScopedClient } from "../src/api/scope.mjs";
import { ContentCache } from "../src/cache/content-store.mjs";
import { manageCache } from "../src/cache/management.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const options = { skip: missingServer, timeout: 60000 };
async function fixture(t) {
  const previous = process.env;
  process.env = { ...previous };
  t.after(() => { process.env = previous; });
  for (const key of Object.keys(process.env)) if (key.startsWith("CAPSULE_")) delete process.env[key];
  const token = "preview-only";
  const { application, clientHome, directory } = await serverFixture(t, { token });
  Object.assign(process.env, {
    CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome,
    CAPSULE_SERVER_URL: application.url, CAPSULE_TOKEN: token,
  });
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(new URL(input).origin, application.url);
    return localFetch(input, init);
  });
  const calls = [];
  application.server.on("request", (req, res) => {
    const item = { path: new URL(req.url, application.url).pathname, range: req.headers.range, method: req.method };
    calls.push(item);
    res.once("finish", () => { item.status = res.statusCode; });
  });
  async function put(name, kind, bytes, entry) {
    const cap = await application.capsules.create({ name, kind });
    const file = join(directory, name + ".bin");
    await writeFile(file, bytes);
    const saved = await application.capsules.putFile(name, entry, file, cap.token);
    application.mounts.mount({ name, path: "/" + name });
    return saved;
  }
  return { application, calls, put, directory, localFetch, config: { home: clientHome, serverUrl: application.url, token } };
}

test("统一 JS 客户端复用页、文字、附件与派生结果，热切换无需远程请求和本机写锁", options, async t => {
  const { calls, put, config, application } = await fixture(t);
  process.env.CAPSULE_SKILL_NAME = "素材整理";
  const a = await put("a.txt", "text", "第一版");
  const b = await put("文库", "files", "说明", "note.txt");
  const client = createSkillClient();
  const [first, second] = await Promise.all([client.list("/", { limit: 10 }), client.list({ limit: 10, path: "/" })]);
  assert.equal(calls.length, 1);
  first.items.length = 0;
  assert.equal(second.items.length, 2);
  const again = await client.list("/", { limit: 10 });
  assert.equal(again.sessionHit, true);
  assert.equal(again.items.length, 2);
  assert.equal(await client.readText(a.name), "第一版");
  assert.equal(await client.readText(b.name, { entry: "note.txt" }), "说明");
  assert.equal(calls.length, 3);
  calls.length = 0;
  const index = t.mock.method(ContentCache.prototype, "index");
  const entry = t.mock.method(ContentCache.prototype, "entry");
  const mutable = await client.open(a.name);
  mutable.fill(0);
  assert.equal(await client.readText(a.name), "第一版");
  assert.equal(await client.readText(b.name, { entry: "note.txt" }), "说明");
  assert.equal(index.mock.callCount(), 0);
  assert.equal(entry.mock.callCount(), 0);
  const create = t.mock.fn(bytes => bytes + "摘要");
  const derive = () => client.cache.getOrCreate({ source: a.name, operation: "摘要", version: 1, create });
  assert.equal((await derive()).toString(), "第一版摘要");
  assert.equal((await derive()).toString(), "第一版摘要");
  assert.equal(create.mock.callCount(), 1);
  assert.equal(calls.length, 0);
  assert.equal((await manageCache(config)).byCategory.derived.entries, 1);
  await manageCache(config, { clear: true });
  assert.equal(await client.readText(a.name), "第一版");
  assert.equal(calls.at(-1).status, 200);
  await application.capsules.update(a.name, { token: a.token, description: "新简介" });
  await assert.rejects(client.open(a.name, { expectedToken: a.token }), { code: "CONTENT_VERSION_CHANGED" });
  const fresh = await client.list("/", { limit: 10, fresh: true });
  assert.equal(fresh.items.find(x => x.name === a.name).description, "新简介");
  await assert.rejects(client.open(a.name, { commit: a.commit }), { code: "PREVIEW_CHANGED" });
});

test("Markdown 默认入口和 README 只需核对一次别名，页面缓存不可用来切换库", options, async t => {
  const { calls, application, config } = await fixture(t);
  const name = "说明.md";
  await application.capsules.create({ name, kind: "markdown", body: "示例" });
  application.mounts.mount({ name, path: "/" + name });
  const client = createSkillClient();
  await client.list();
  assert.equal(await client.readText(name), "示例");
  assert.equal(await client.readText(name, { entry: "README.md" }), "示例");
  assert.equal(calls.at(-1).status, 304);
  calls.length = 0;
  assert.equal(await client.readText(name, { entry: "README.md" }), "示例");
  assert.equal((await manageCache(config)).entries, 1);
  await assert.rejects(client.readText(name, { scope: "错误的库" }), /scope/);
  assert.equal(calls.length, 0);
});

test("Skill 原有回环路由只返回已登记媒体，预览地址绑定版本，不暴露令牌或任意路径", options, async t => {
  const { calls, put, application, localFetch } = await fixture(t);
  const a = await put("a.jpg", "image", "hello");
  const client = createSkillClient();
  await client.list();
  const path = await client.previewUrl(a.name);
  assert.match(path, /^media\/[a-f0-9]{64}$/);
  assert.equal(await client.previewUrl(a.name), path);
  assert.equal(calls.length, 1);
  await assert.rejects(client.previewUrl("script.html"), { status: 415 });
  const server = createServer((req, res) => client.servePreview(req, res, req.url.slice(1)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const get = (key, headers) => localFetch("http://127.0.0.1:" + server.address().port + "/" + key, { headers });
  assert.equal((await get(path + "0")).status, 404);
  const response = await get(path);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("X-Capsule-Token"), null);
  assert.equal(await response.text(), "hello");
  const tag = response.headers.get("ETag");
  assert.ok(tag);
  assert.match(response.headers.get("Cache-Control"), /must-revalidate/u);
  assert.equal((await get(path, { "If-None-Match": tag })).status, 304);
  calls.length = 0;
  const part = await get(path, { Range: "bytes=1-2" });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), "el");
  assert.equal(calls.length, 0);
  await application.capsules.update(a.name, { token: a.token, description: "改版" });
  client.invalidate();
  assert.notEqual(await client.previewUrl(a.name), path);
  assert.equal((await get(path, { "If-None-Match": tag })).status, 409);
  process.env.CAPSULE_TOKEN = "other";
  assert.equal((await get(path)).status, 409);
  assert.equal((await get(path)).status, 404);
});

test("跨卡片切换不发请求，刷新后两项共享一个目录重验，跨实例继续复用统一缓存", options, async t => {
  const { calls, put, application, config } = await fixture(t);
  const a = await put("a.jpg", "image", "first");
  const b = await put("图库", "files", "second", "assets/b.jpg");
  const view = createSkillPreviewSession();
  const read = (session, row, entry) => session.withPreview(row.name, entry, { commit: row.commit }, source => source.text());
  const both = session => Promise.all([read(session, a), read(session, b, "assets/b.jpg")]);
  await assert.rejects(read(view, a), { code: "PREVIEW_CHANGED" });
  const first = await view.readSkillDirectory({ path: "/" });
  assert.equal(first.cacheHit, false);
  assert.deepEqual(await both(view), ["first", "second"]);
  assert.deepEqual(calls.map(item => item.method), ["GET", "GET", "GET"]);
  assert.deepEqual((await manageCache(config)).mediaByExtension.image, { entries: 2, usedBytes: 11 });
  calls.length = 0;
  assert.deepEqual(await both(view), ["first", "second"]);
  assert.equal(calls.length, 0);
  view.invalidate();
  assert.deepEqual(await both(view), ["first", "second"]);
  assert.deepEqual(calls.map(item => [item.path, item.status]), [["/api/mounts", 304]]);
  calls.length = 0;
  const reopened = createSkillPreviewSession();
  assert.equal((await reopened.readSkillDirectory({ path: "/" })).cacheHit, true);
  assert.deepEqual(await both(reopened), ["first", "second"]);
  assert.equal(calls.length, 1);

  const newer = await application.capsules.update(a.name, { description: "新简介", token: a.token });
  reopened.invalidate();
  await assert.rejects(read(reopened, a), { code: "PREVIEW_CHANGED" });
  assert.equal(await read(reopened, newer), "first");
  assert.equal(calls.at(-1).status, 304);
  await manageCache(config, { clear: true });
  assert.equal(await read(reopened, newer), "first");
  assert.equal(calls.at(-1).status, 200);
  process.env.CAPSULE_TOKEN = "different";
  await assert.rejects(read(reopened, newer), { code: "PREVIEW_CHANGED" });
});

test("大视频精确传输 Range，整件预览只发一次 GET，普通下载仍单独校验", options, async t => {
  const { calls, put, config } = await fixture(t);
  const size = 18 * 1024 * 1024;
  const cap = await put("clip.mp4", "video", Buffer.alloc(size, 0x61));
  const session = createSkillPreviewSession();
  await session.searchSkillCapsules({ path: "/", kind: "video" });
  const read = () => session.withPreview(cap.name, undefined, { commit: cap.commit, range: "bytes=4-6" }, async res => {
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("Content-Range"), "bytes 4-6/" + size);
    return res.text();
  });
  assert.equal(await read(), "aaa");
  assert.deepEqual(calls.map(x => x.method), ["GET", "GET"]);
  assert.equal(calls[1].range, "bytes=4-6");
  assert.deepEqual((await manageCache(config)).mediaByExtension.video, { entries: 0, usedBytes: 0 });
  await session.readSkillDirectory({ path: "/" });
  calls.length = 0;
  const received = await session.withPreview(cap.name, undefined, { commit: cap.commit }, async res => (await res.arrayBuffer()).byteLength);
  assert.equal(received, size);
  assert.deepEqual(calls.map(x => [x.method, x.range]), [["GET", undefined]]);
  calls.length = 0;
  const range = "bytes=4-6";
  assert.equal(await withSkillContentStream(cap.name, undefined, { range, expectedToken: cap.token }, res => res.text()), "aaa");
  assert.deepEqual(calls.map(x => x.method), ["HEAD"]);
  calls.length = 0;
  assert.equal(await read(), "aaa");
  assert.equal(calls.length, 0, "有当前提交授权的局部预览不再传输正文");
  await assert.rejects(withSkillContentStream(cap.name, undefined, { range, expectedToken: "stale" }, res => res.text()),
    { code: "CONTENT_VERSION_CHANGED" });
});

test("权限窗口结束后并发切换只重验一页，撤权不返回本地原件，调用方不能篡改提交", options, async t => {
  const { application, calls, put } = await fixture(t);
  const a = await put("a.png", "image", "AAA");
  const b = await put("b.png", "image", "BBB");
  const { access } = application;
  const admin = access.authenticate({ headers: { authorization: "Bearer " + process.env.CAPSULE_TOKEN } });
  const { user } = access.createUser(admin, { name: "预览读者", role: "editor" });
  const issued = access.createCredential(admin, { userId: user.id, label: "预览校验" });
  process.env.CAPSULE_TOKEN = issued.token;
  const view = createSkillPreviewSession();
  const page = await view.readSkillDirectory({ path: "/" });
  const read = item => view.withPreview(item.name, undefined, { commit: item.commit }, res => res.text());
  page.items[0].commit = "not-authorized";
  await assert.rejects(read(page.items[0]), { code: "PREVIEW_CHANGED" });
  assert.deepEqual(await Promise.all([read(a), read(b)]), ["AAA", "BBB"]);
  calls.length = 0;
  const afterExpiry = performance.now() + 61000;
  t.mock.method(performance, "now", () => afterExpiry);
  access.setGrant(admin, a.name, { permission: "none", revision: access.grants(admin, a.name).revision });
  await Promise.all([assert.rejects(read(a), { code: "PREVIEW_CHANGED" }), read(b).then(value => assert.equal(value, "BBB"))]);
  assert.deepEqual(calls.map(c => c.path), ["/api/mounts"]);
  access.revokeCredential(admin, issued.credential.id, { revision: 1 });
  await assert.rejects(view.searchSkillCapsules({ path: "/" }), { status: 401 });
  await assert.rejects(read(b), { status: 401 });
});

test("同包多张缩略图只核对一次包版本，包更新时不复用旧图", options, async t => {
  const { application, calls, put, directory, config } = await fixture(t);
  const a = await put("a.png", "image", "A");
  const b = await put("b.png", "image", "B");
  const bundle = await put("gallery", "files", "small A", "a.jpg");
  const current = await application.capsules.putFile(bundle.name, "b.jpg", join(directory, "b.png.bin"), bundle.token);
  Object.assign(process.env, { CAPSULE_SKILL_NAME: bundle.name, CAPSULE_SKILL_COMMIT: current.commit });
  for (const [entry, bytes] of [["a.jpg", "small A"], ["b.jpg", "B"]]) {
    const sha = createHash("sha256").update(bytes).digest("hex");
    const oid = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    await writeFile(join(directory, entry), "\0capsule-media-v1 " + sha + " " + oid + " " + bytes.length + "\n");
  }
  const session = createSkillPreviewSession();
  const [first, second] = await Promise.all([session.readSkillDirectory(), session.readSkillDirectory()]);
  assert.notEqual(first.items, second.items);
  assert.equal(calls.length, 1);
  const read = (row, entry) => session.withPreview(row.name, undefined, {
    commit: row.commit, thumbnail: { root: directory, entry },
  }, res => res.text());
  const both = () => Promise.all([read(a, "a.jpg"), read(b, "b.jpg")]);
  calls.length = 0;
  assert.deepEqual(await both(), ["small A", "B"]);
  assert.equal(calls.filter(c => c.path === "/api/capsules/gallery").length, 1);
  calls.length = 0;
  assert.deepEqual(await both(), ["small A", "B"]);
  assert.equal(calls.length, 0);
  const scope = "内部图库";
  await application.capsules.create({ name: scope, kind: "code" });
  const inner = await createScopedClient(config, scope);
  await inner.json("/api/capsules", "POST", { name: "index.txt", body: "A" });
  const scoped = createSkillClient({ scope, incarnation: inner.scope.incarnation });
  const { commit } = await scoped.stat("index.txt");
  const options = { commit, thumbnail: { root: directory, entry: "a.jpg" } };
  assert.equal(await scoped.withPreview("index.txt", undefined, options, res => res.text()), "small A");
  calls.length = 0;
  assert.equal(await scoped.withPreview("index.txt", undefined, options, res => res.text()), "small A");
  assert.equal(calls.length, 0);
  await application.capsules.update(bundle.name, { token: current.token, description: "新版" });
  session.invalidate();
  await assert.rejects(read(a, "a.jpg"), { code: "PREVIEW_CHANGED" });
});

test("小视频局部预览先核实范围，普通流式接口已缓存的完整原件不再逐个重验", options, async t => {
  const { put, calls } = await fixture(t);
  const cap = await put("short.mp4", "video", Buffer.alloc(3 * 1024 * 1024, 0x61));
  const session = createSkillPreviewSession();
  await session.readSkillDirectory();
  const read = range => session.withPreview(cap.name, undefined, { commit: cap.commit, range }, r => r.text());
  await assert.rejects(read("bytes=99999999-"), { status: 416 });
  assert.deepEqual(calls.map(c => c.method), ["GET", "GET"]);
  assert.equal(await read("bytes=0-3"), "aaaa");
  assert.equal(calls.at(-1).range, "bytes=0-3");
  await withSkillContentStream(cap.name, undefined, { expectedToken: cap.token }, r => r.arrayBuffer());
  calls.length = 0;
  assert.equal(await read("bytes=-4"), "aaaa");
  assert.equal(calls.length, 0);
  const another = await put("b.png", "image", "saved");
  await withSkillContentStream(another.name, undefined, { expectedToken: another.token }, r => r.text());
  await session.readSkillDirectory();
  calls.length = 0;
  const result = await session.withPreview(another.name, undefined, { commit: another.commit }, r => r.text());
  assert.equal(result, "saved");
  assert.equal(calls.length, 0);
});

test("清单按工作区核权，不可变附件跨提交免复核，派生命中不打开原件", options, async t => {
  const { application, calls, put, config } = await fixture(t);
  process.env.CAPSULE_SKILL_NAME = "排版";
  const bytes = Buffer.from("不可变附件");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const entry = "assets/blobs/" + sha256 + ".bin";
  const { name } = await put("工作区", "files", bytes, entry);
  const client = createSkillClient();
  const guessed = await application.capsules.stat(name);
  await assert.rejects(client.open(name, { commit: guessed.commit, entry, sha256 }), { code: "PREVIEW_CHANGED" });
  const first = await client.stat(name);
  const reference = { entry, sha256, commit: first.commit };
  await assert.rejects(client.open(name, { ...reference, entry: "assets/old.bin" }), /SHA-256/);
  await assert.rejects(client.open(name, { ...reference, expectedToken: first.token }), /逐次核验/);
  calls.length = 0;
  const stream = () => client.withImmutable(name, reference, async response => Buffer.from(await response.arrayBuffer()));
  assert.deepEqual(await Promise.all([stream(), stream()]), [bytes, bytes]);
  assert.equal(calls.length, 1);
  const derive = t.mock.fn(async response => (await response.text()).slice(0, 2));
  const thumbnail = () => client.cache.getOrCreate({
    ...reference, source: name, operation: "缩略", version: 1, createFromStream: derive,
  });
  assert.equal(String(await thumbnail()), "不可");
  await application.capsules.update(name, { token: first.token, description: "其他工程保存" });
  const next = await client.stat(name);
  assert.notEqual(first.commit, next.commit);
  await assert.rejects(stream(), { code: "PREVIEW_CHANGED" });
  reference.commit = next.commit;
  calls.length = 0;
  assert.deepEqual(await client.open(name, reference), bytes);
  const cache = new ContentCache(config);
  const id = cache.identity(name, entry);
  await cache.entry(id, () => cache.discard(id));
  assert.equal(String(await thumbnail()), "不可");
  assert.equal(derive.mock.callCount(), 1);
  const local = t.mock.fn(() => Buffer.from(bytes));
  assert.deepEqual(await client.open(name, { ...reference, local }), bytes);
  assert.deepEqual(await client.open(name, { ...reference, local }), bytes);
  assert.equal(local.mock.callCount(), 1);
  assert.equal(calls.length, 0);
  client.invalidate();
  await Promise.all([stream(), thumbnail()]);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].path.endsWith("/content"));
  await manageCache(config, { clear: true });
  assert.deepEqual(await client.open(name, { ...reference, local: () => Buffer.from("本机损坏") }), bytes);
  assert.equal(calls.length, 2);
  assert.equal(calls.at(-1).status, 200);
});

test("不可变读取拒绝错误摘要，权限复核失败后原件与派生缓存都不可交付", options, async t => {
  const { application, put, config } = await fixture(t);
  process.env.CAPSULE_SKILL_NAME = "素材";
  const sha256 = createHash("sha256").update("asset").digest("hex");
  const entry = "assets/blobs/" + sha256 + ".bin";
  const { name } = await put("库", "files", "asset", entry);
  const { name: invalid } = await put("不匹配", "files", "other", entry);
  const client = createSkillClient();
  const consume = t.mock.fn(res => res.text());
  await assert.rejects(client.withImmutable(invalid,
    { entry, sha256, commit: (await client.stat(invalid)).commit }, consume));
  assert.equal(consume.mock.callCount(), 0);
  const { access } = application;
  const admin = access.authenticate({ headers: { authorization: "Bearer " + config.token } });
  const { user } = access.createUser(admin, { name: "新读者", role: "editor" });
  process.env.CAPSULE_TOKEN = access.createCredential(admin, { userId: user.id, label: "读者" }).token;
  const ref = { entry, sha256, commit: (await client.stat(name)).commit };
  const derived = () => client.cache.getOrCreate({ source: name, ...ref, operation: "mini", version: 1, create: b => b });
  assert.deepEqual(await derived(), Buffer.from("asset"));
  access.setGrant(admin, name, { permission: "none", revision: access.grants(admin, name).revision });
  const missing = "1".repeat(64);
  await assert.rejects(client.open(name, { ...ref, entry: missing + ".bin", sha256: missing }), { status: 404 });
  await assert.rejects(derived(), { status: 404 });
  await assert.rejects(client.stat(name), { status: 404 });
  await assert.rejects(client.withImmutable(name, ref, consume), { status: 404 });
  assert.equal(consume.mock.callCount(), 0);
});

test("主动核对更新列表且保留同页其他项，切换账号丢弃在途派生结果", options, async t => {
  const { application, config, put } = await fixture(t);
  new ConnectionStore().write({ version: 1, serverUrl: config.serverUrl, session: {
    token: "old-session", expiresAt: "2000-01-01T00:00:00Z",
  } });
  process.env.CAPSULE_SKILL_NAME = "预览器";
  const a = await put("first.txt", "text", "source");
  const b = await put("second.jpg", "image", "second");
  const client = createSkillClient();
  await client.list("/");
  await client.stat(a.name);
  const next = await application.capsules.update(a.name, { token: a.token, description: "已修改" });
  await client.stat(a.name);
  assert.equal((await client.list("/")).items.find(item => item.name === a.name).commit, next.commit);
  assert.equal(String(await client.open(b.name, { commit: b.commit })), "second");
  const { access } = application;
  const admin = access.authenticate({ headers: { authorization: "Bearer " + config.token } });
  const { user } = access.createUser(admin, { name: "其他人", role: "editor" });
  await assert.rejects(client.cache.getOrCreate({
    source: a.name, operation: "extract", version: 1, fresh: true,
    async create(bytes) {
      process.env.CAPSULE_TOKEN = access.createCredential(admin, { userId: user.id, label: "切换" }).token;
      await client.stat(b.name);
      return bytes;
    },
  }), { code: "PREVIEW_CHANGED" });
});
