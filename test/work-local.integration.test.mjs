import assert from "node:assert/strict";
import test from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { ContentCache } from "../src/cache/content-store.mjs";
import { configuredConnection } from "../src/operations/auth.mjs";
import { workingCopy } from "../src/work/service.mjs";
import { transaction } from "../src/work/store.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const name = "素材库";
const entry = "media/clip.mp4";
const settings = { skip: missingServer, timeout: 120000 };
async function fixture(t) {
  const { application, clientHome } = await serverFixture(t);
  const config = configuredConnection({ CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome,
    CAPSULE_SERVER_URL: application.url, CAPSULE_TOKEN: "integration-only-token" });
  const api = new ApiClient(config);
  const created = await api.json("/api/capsules", "POST", { name, kind: "files" });
  const head = await api.putText(name, "index.txt", "原索引", created.token);
  const work = workingCopy(api);
  const reader = fetcher => workingCopy(new ApiClient(config, fetcher));
  return { api, work, reader, config, clientHome, head };
}

test("128 MiB 附件真实上传，确认后改用有界原件缓存，清单保留在工作基线", settings, async t => {
  const { work, reader, config } = await fixture(t);
  const size = 128 * 1024 ** 2;
  const bytes = Buffer.alloc(size, 77);
  const { revision } = await work.stat({ name });
  const saved = await work.submit({ name, revision, changes: [
    { entry, bytes, retain: false }, { entry: "index.txt", text: "清单" },
  ] });
  const request = { name, revision: saved.revision, entry, localOnly: true };
  assert.ok((await work.read(request)).bytes.equals(bytes));
  let writes = 0;
  const upload = reader((url, init) => {
    if (init.method === "PUT") {
      writes++;
      assert.equal(init.headers.get("Content-Length"), String(size));
      assert.equal(init.duplex, "half");
    }
    return fetch(url, init);
  });
  await upload.flush({ limit: 1 });
  const part = await work.status({ id: saved.id });
  assert.equal(part.done, 1, JSON.stringify(part));
  assert.equal(writes, 1);
  assert.ok((await work.read(request)).bytes.equals(bytes));
  const receipt = await work.wait({ id: saved.id });
  assert.equal(receipt.state, "confirmed");
  assert.equal((await work.read(request)).notLocal, true);
  assert.equal((await work.read({ ...request, entry: "index.txt" })).bytes.toString(), "清单");
  const cache = new ContentCache(config);
  assert.ok((await cache.entries(name)).includes(entry));
  const verified = reader((url, init) => {
    if (new URL(url).pathname.endsWith("/content")) assert.equal(init.method, "HEAD");
    return fetch(url, init);
  });
  const result = await verified.read({ name, entry, retain: false, reportSource: true });
  assert.equal(result.source, "cache");
  assert.ok(result.bytes.equals(bytes));
  assert.equal((await work.read(request)).notLocal, true);
});

test("工作原件限制独立于单组字节和项数，越限后不入队", settings, async t => {
  const { work } = await fixture(t);
  const { revision } = await work.stat({ name });
  const size = 128 * 1024 ** 2;
  const bytes = Buffer.alloc(size + 1);
  const check = changes => assert.rejects(work.submit({ name, revision, changes }), { code: "WORK_INPUT" });
  await check([{ entry, bytes }]);
  await check([{ entry, bytes: bytes.subarray(0, size) },
    { entry: "other", bytes: bytes.subarray(0, size) }, { entry: "index.txt", text: "x" }]);
  await check(Array.from({ length: 1001 }, (_, i) => ({ entry: String(i), text: "" })));
  await check([{ entry, text: "拒绝", retain: "false" }]);
  await check([{ entry, delete: true, retain: false }]);
  assert.equal((await work.status()).total, 0);
});

test("本机探测区分未下载、排队替换和删除，校验版本与授权且不会读远端内容", settings, async t => {
  const { work, reader, clientHome } = await fixture(t);
  const target = { name, entry: "index.txt" };
  let contents = 0;
  const probe = reader((url, init) => {
    if (new URL(url).pathname.endsWith("/content")) contents++;
    return fetch(url, init);
  });
  const local = { ...target, localOnly: true };
  const missing = await probe.read(local);
  assert.equal(missing.notLocal, true);
  assert.equal(missing.bytes, undefined);
  assert.equal(missing.deleted, undefined);
  await assert.rejects(probe.read({ ...local, localOnly: 1 }), { code: "WORK_INPUT" });
  assert.equal((await work.read(target)).bytes.toString(), "原索引");
  assert.equal((await probe.read(local)).bytes.toString(), "原索引");

  // Exercise the first write after upgrading with an actual queued item.
  const changes = [{ entry: "draft.txt", text: "旧待办" }];
  const old = await work.submit({ name, revision: missing.revision, changes });
  await transaction(clientHome, db => db.exec("ALTER TABLE work_parts DROP COLUMN retain"));
  const repeated = await work.submit({ name, revision: missing.revision, requestId: old.id, changes });
  assert.equal(repeated.id, old.id);
  const replace = { name, revision: old.revision, changes: [{ entry: target.entry, text: "新索引", retain: false }] };
  const saved = await work.submit(replace);
  await assert.rejects(work.submit({ ...replace, requestId: saved.id, changes: [{ entry: target.entry, text: "新索引" }] }),
    { code: "REQUEST_REUSED" });
  await assert.rejects(probe.read({ ...local, revision: old.revision }), { code: "WORK_CHANGED" });
  assert.equal((await probe.read({ ...local, revision: saved.revision })).bytes.toString(), "新索引");
  await work.wait({ id: saved.id });
  assert.equal((await probe.read({ ...local, entry: "draft.txt" })).bytes.toString(), "旧待办");
  assert.equal((await probe.read(local)).notLocal, true);
  const next = await work.submit({ name, revision: saved.revision, changes: [{ entry: target.entry, delete: true }] });
  assert.equal((await probe.read(local)).deleted, true);
  await work.wait({ id: next.id });
  assert.equal((await probe.read(local)).deleted, true);
  assert.equal(contents, 0);
  const denied = reader(async () => Response.json({}, { status: 403 }));
  await assert.rejects(denied.read({ ...local, fresh: true }), { status: 403 });
  await assert.rejects(denied.read(local), { status: 403 });
});

test("同一工作版上传时重读原件和授权，拒绝跨工作版或跟随外部变更", settings, async t => {
  const { work, reader, api } = await fixture(t);
  const { revision } = await work.stat({ name });
  const job = await work.submit({ name, revision, changes: ["a", "b", "c"].map(entry => ({ entry, text: entry })) });
  const request = { name, entry: "index.txt", revision: job.revision, retain: false };
  let reads = 0;
  const racing = reader(async (url, init) => {
    if (!new URL(url).pathname.endsWith("/content")) return fetch(url, init);
    reads++;
    // Race both before server validation and after response headers.
    if (reads === 1) await work.flush({ limit: 1 });
    const response = await fetch(url, init);
    if (reads === 2) await work.flush({ limit: 1 });
    return response;
  });
  const result = await racing.read(request);
  assert.equal(reads, 3);
  assert.equal(result.revision, job.revision);
  assert.equal(result.bytes.toString(), "原索引");
  assert.equal(result.token, (await work.stat({ name })).token);
  let metadata = 0;
  const last = reader(async (url, init) => {
    const response = await fetch(url, init);
    if (url.endsWith(api.path(name)) && ++metadata === 1) await work.flush();
    return response;
  });
  const complete = await last.read({ ...request, fresh: true });
  assert.equal(complete.lastRevision, job.revision);
  assert.equal(complete.revision, (await work.status({ id: job.id })).commit);
  assert.equal(complete.bytes.toString(), "原索引");
  assert.equal(metadata, 2);
  const other = reader(async (url, init) => {
    const response = await fetch(url, init);
    if (new URL(url).pathname.endsWith("/content"))
      await work.submit({ name, revision: job.revision, changes: [{ entry: "d", text: "后续工作" }] });
    return response;
  });
  await assert.rejects(other.read(request), { code: "WORK_CHANGED" });
  const head = await work.stat({ name });
  await api.putText(name, "index.txt", "其他人编辑", head.token);
  await assert.rejects(work.read({ ...request, revision: head.revision }), { code: "CONTENT_VERSION_CHANGED" });
  assert.equal((await work.status({ id: head.id })).state, "queued");
});

test("部分确认的可重取附件随冲突分支归档，已确认片段仍可恢复", settings, async t => {
  const { work, api } = await fixture(t);
  const { revision } = await work.stat({ name });
  const job = await work.submit({ name, revision, changes: [
    { entry, text: "附件", retain: false }, { entry: "index.txt", text: "清单" },
  ] });
  await work.flush({ limit: 1 });
  const head = await work.stat({ name });
  const remote = await api.putText(name, "index.txt", "冲突", head.token);
  await work.flush();
  assert.equal((await work.status({ id: job.id })).state, "conflict");
  assert.equal((await work.read({ name, entry, localOnly: true })).bytes.toString(), "附件");
  await work.resolve({ id: job.id, revision: job.revision, remoteToken: remote.token, strategy: "remote" });
  assert.equal((await work.recover({ id: job.id, pos: 0 })).bytes.toString(), "附件");
});

test("保存前刷新授权遇到上一组回执时只重查授权，后续保存仍校验版本且只入队一次", settings, async t => {
  const { work, reader, api, clientHome } = await fixture(t);
  const { revision } = await work.stat({ name });
  const first = await work.submit({ name, revision, changes: [{ entry: "first", text: "第一组" }] });
  await transaction(clientHome, db => db.exec("UPDATE work_spaces SET checked=0"));
  let probes = 0;
  const next = reader(async (url, init) => {
    assert.equal(init.method, "GET");
    const response = await fetch(url, init);
    if (url.endsWith(api.path(name)) && ++probes === 1) await work.flush({ limit: 1 });
    return response;
  });
  const input = { name, revision: first.revision, changes: [{ entry: "second", text: "第二组" }] };
  const second = await next.submit(input);
  assert.equal(probes, 2);
  const confirmed = await work.status({ id: first.id });
  assert.equal(confirmed.state, "confirmed");
  assert.equal((await work.status({ id: second.id })).initialToken, confirmed.token);
  await assert.rejects(next.submit(input), { code: "WORK_CHANGED" });
  assert.deepEqual((await work.status({ history: true })).counts, { queued: 1, confirmed: 1 });
});
