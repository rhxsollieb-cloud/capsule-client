import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createScopedClient } from "../src/api/scope.mjs";
import { getOrCreateDerived } from "../src/skills/derived.mjs";
import { ContentCache, contentLimits, derivedEntry } from "../src/cache/content-store.mjs";
import { manageCache } from "../src/cache/management.mjs";
import { withClientDatabase } from "../src/storage/database.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const options = { skip: missingServer, timeout: 60000 };
const base = { source: "正文.txt", operation: "uppercase", version: 1 };

async function fixture(t) {
  const previous = process.env;
  process.env = Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith("CAPSULE_")));
  t.after(() => { process.env = previous; });
  const token = "derived-test";
  const { application, clientHome, directory } = await serverFixture(t, { token });
  const config = { home: clientHome, serverUrl: application.url, token };
  Object.assign(process.env, {
    CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome, CAPSULE_SERVER_URL: application.url,
    CAPSULE_TOKEN: token, CAPSULE_SKILL_NAME: "排版",
  });
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(new URL(url).origin, application.url);
    return localFetch(url, init);
  });
  const cap = await application.capsules.create({ name: base.source, body: "first" });
  const create = t.mock.fn((bytes, context) => {
    assert.ok(Buffer.isBuffer(bytes));
    assert.deepEqual(Object.keys(context), ["signal"]);
    return bytes.toString().toUpperCase();
  });
  const read = (changes = {}) => getOrCreateDerived({ ...base, create, ...changes });
  return { application, directory, config, cap, read, create };
}

test("并发同键只计算一次，递归排序参数且保留数组顺序，操作、版本及原件内容各自影响复用", options, async t => {
  const { application, directory, cap, read, create } = await fixture(t);
  const a = { scale: 2, crop: [{ x: 1, y: 2 }, 3] };
  const b = { crop: [{ y: 2, x: 1 }, 3], scale: 2 };
  const [one, two] = await Promise.all([read({ params: a }), read({ params: b })]);
  assert.deepEqual(one, Buffer.from("FIRST"));
  one.fill(0);
  assert.deepEqual(two, Buffer.from("FIRST"));
  assert.equal(create.mock.callCount(), 1);
  await read({ params: { ...b, crop: b.crop.toReversed() } });
  await read({ params: a, version: "v2" });
  await read({ params: a, operation: "another" });
  assert.equal(create.mock.callCount(), 4);
  const newer = await application.capsules.update(cap.name, { token: cap.token, description: "改简介" });
  await assert.rejects(read({ params: b, expectedToken: cap.token }), { code: "CONTENT_VERSION_CHANGED" });
  await read({ params: b, expectedToken: newer.token });
  assert.equal(create.mock.callCount(), 4);
  const file = join(directory, "new.txt");
  await writeFile(file, "second");
  await application.capsules.putFile(cap.name, undefined, file, newer.token);
  assert.deepEqual(await read({ params: a }), Buffer.from("SECOND"));
  assert.equal(create.mock.callCount(), 5);
});

test("同名同字节按 Skill、来源、附件、登录身份和内部库身份隔离", options, async t => {
  const { application, read, create, config, directory } = await fixture(t);
  await read();
  process.env.CAPSULE_SKILL_NAME = "新工具";
  await read();
  const scope = "测试空间";
  await application.capsules.create({ name: scope, kind: "code" });
  const file = join(directory, "first.txt");
  await writeFile(file, "first");
  const scoped = await createScopedClient(config, scope);
  await scoped.json("/api/capsules", "POST", { name: base.source, body: "first" });
  await read({ scope });
  await read({ scope });
  const source = "附件";
  let cap = await application.capsules.create({ name: source, kind: "files" });
  for (const entry of ["a.txt", "b.txt"]) {
    cap = await application.capsules.putFile(source, entry, file, cap.token);
    await read({ source, entry });
  }
  assert.equal(create.mock.callCount(), 5);
  const { access } = application;
  const admin = access.authenticate({ headers: { authorization: "Bearer " + config.token } });
  const { user } = access.createUser(admin, { name: "新读者", role: "editor" });
  process.env.CAPSULE_TOKEN = access.createCredential(admin, { userId: user.id, label: "第二身份" }).token;
  await read();
  assert.equal(create.mock.callCount(), 6);
  delete process.env.CAPSULE_SKILL_NAME;
  await assert.rejects(read());
});

test("损坏后重建，派生条目共享统一迁移与清空，不参与写后原件刷新，撤权不能使用本地结果", options, async t => {
  const { application, config, directory, read, create } = await fixture(t);
  const { access } = application;
  const admin = access.authenticate({ headers: { authorization: "Bearer " + config.token } });
  const { user } = access.createUser(admin, { name: "读者", role: "editor" });
  process.env.CAPSULE_TOKEN = access.createCredential(admin, { userId: user.id, label: "临时" }).token;
  await read();
  const cache = new ContentCache(config);
  assert.deepEqual(await cache.entries(base.source), [undefined]);
  const row = await withClientDatabase(config.home, db => db.prepare(
    "SELECT file FROM content_cache WHERE name=? AND entry=?"
  ).get(base.source, derivedEntry));
  await writeFile(join(cache.files, row.file), "BROKE");
  assert.deepEqual(await read(), Buffer.from("FIRST"));
  assert.equal(create.mock.callCount(), 2);
  const moved = await manageCache(config, { moveTo: join(directory, "moved") });
  assert.equal(moved.moveBytes, 10);
  assert.deepEqual(moved.byCategory.text, { entries: 1, usedBytes: 5 });
  assert.deepEqual(moved.byCategory.derived, { entries: 1, usedBytes: 5 });
  await read();
  assert.equal(create.mock.callCount(), 2);
  assert.equal((await manageCache(config, { clear: true })).removeEntries, 2);
  await read();
  access.setGrant(admin, base.source, { permission: "none", revision: access.grants(admin, base.source).revision });
  await assert.rejects(read(), { status: 404 });
  assert.equal(create.mock.callCount(), 3);
});

test("非法参数、失败、中断和超限均不产生派生缓存，不重试回调", options, async t => {
  const { config, read, create } = await fixture(t);
  const cycle = {};
  cycle.self = cycle;
  for (const params of [cycle, { width: NaN }, { value: undefined }, [1, , 2]]) await assert.rejects(read({ params }), TypeError);
  assert.equal(create.mock.callCount(), 0);
  const fail = t.mock.fn(() => { throw new Error("计算失败"); });
  await assert.rejects(read({ create: fail }), /计算失败/);
  assert.equal(fail.mock.callCount(), 1);
  const controller = new AbortController();
  await assert.rejects(read({ signal: controller.signal, create: (_bytes, { signal }) => {
    assert.equal(signal, controller.signal);
    controller.abort();
    return "cancelled";
  } }), { name: "AbortError" });
  await assert.rejects(read({ create: () => Buffer.alloc(contentLimits.fileBytes + 1) }), { code: "CONTENT_TOO_LARGE" });
  await assert.rejects(read({ create: () => ({}) }), TypeError);
  assert.equal((await manageCache(config)).entries, 1, "仅保留验证成功的原件");
  assert.deepEqual(await read({ create: () => Uint8Array.of(0, 1) }), Buffer.from([0, 1]));
  await manageCache(config, { limitGB: 0 });
  assert.deepEqual(await read(), Buffer.from("FIRST"));
  assert.equal((await manageCache(config)).entries, 0);
});
