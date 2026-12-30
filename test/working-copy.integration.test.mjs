import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeFile, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { ApiClient } from "../src/api/client.mjs";
import { configuredConnection } from "../src/operations/auth.mjs";
import { createSkillClient } from "../src/skills/client.mjs";
import { main } from "../src/cli.mjs";
import { workingCopy } from "../src/work/service.mjs";
import { transaction } from "../src/work/store.mjs";
import { performAction } from "../src/ui/actions.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const integration = (name, testCase) => test(name, { skip: missingServer, timeout: 60000 }, async t => {
  const f = await serverFixture(t);
  const env = { CAPSULE_SERVER_URL: f.application.url, CAPSULE_CLIENT_HOME: f.clientHome, CAPSULE_TOKEN: "integration-only-token" };
  const config = configuredConnection(env);
  const api = new ApiClient(config);
  const name = "文稿.txt";
  const base = await api.json("/api/capsules", "POST", { name, kind: "text", body: "初稿" });
  const w = workingCopy(api);
  const opened = await w.read({ name });
  const save = (revision, text, extra) => w.submit({ name, revision, changes: [{ text }], ...extra });
  await testCase({ ...f, t, api, env, name, config, base, w, opened, save });
});

integration("同机 UI、Agent、Skill 共用本地版本，重复请求与并发消费者只产生一次正式写入", async ({ t, name, env, api, opened, save, w, cli, directory }) => {
  for (const [key,value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const skill = createSkillClient().work;
  const requestId = randomUUID();
  const a = await save(opened.revision, "移动一", { mergeKey: "move:1", requestId });
  assert.deepEqual(await save(opened.revision, "移动一", { mergeKey: "move:1", requestId }), a);
  await assert.rejects(save(opened.revision, "移动二", { requestId }), { code: "REQUEST_REUSED" });
  const b = await skill.submit({ name, revision: a.revision, changes: [{ text: "移动二" }], mergeKey: "move:1" });
  assert.equal((await w.status({ id: a.id })).successor, b.id);
  assert.equal((await cli("work","read",name)).text, "移动二");
  assert.equal((await cli("read",name)).body, "初稿");
  const action = (operation, input) => performAction(api, { action: "work", operation, input });
  assert.equal((await action("read",{ name })).text, "移动二");
  const c = await action("submit",{ name, revision: b.revision, changes: [{ text: "复制" }] });
  const file = join(directory, "input.json");
  await writeFile(file, JSON.stringify({ revision: c.revision, changes: [{ text: "删除副本" }] }));
  const d = await cli("work","submit",name,"--file",file);
  assert.equal((await skill.read({ name })).bytes.toString(), "删除副本");
  await assert.rejects(save(c.revision, "覆盖"), { code: "WORK_CHANGED" });
  await Promise.all(Array.from({ length: 4 }, () => cli("work","flush")));
  const saved = await w.wait({ id: d.id });
  assert.equal((await cli("stat", name)).commit, saved.commit);
  assert.equal((await cli("read",name)).body, "删除副本");
  assert.equal((await w.wait({ id: a.id })).id, b.id);
  const receipts = await w.status({ history: true });
  assert.equal(receipts.counts.confirmed, 3);
  assert.equal((await cli("history",name)).items.length, 4);
  assert.equal((await w.status()).total, 0);
  assert.equal((await readFile(join(env.CAPSULE_CLIENT_HOME, "client.sqlite"))).includes(env.CAPSULE_TOKEN), false);
});

integration("不同工程依赖、上传、删除及清缓存，离线切换和重启不丢失", async ({ config, name, w, api, cli }) => {
  const target = { name: "资源", project: "画布" };
  await api.json("/api/capsules", "POST", { name: target.name, kind: "files" });
  const { revision } = await w.stat(target);
  const sheet = { name, project: "画布" };
  const manifest = await w.read(sheet);
  const offline = workingCopy(new ApiClient(config, async () => { throw Error("offline"); }));
  const bytes = Buffer.from([0,1,2,255]);
  const add = await offline.submit({ ...target, revision, changes: [{ entry: "a.png", bytes }, { entry: "b.png", bytes }] });
  const publish = await offline.submit({ ...sheet, revision: manifest.revision, changes: [{ text: "含附件" }], after: [add.id] });
  const remove = await offline.submit({ ...target, revision: add.revision, changes: [{ entry: "b.png", delete: true }], after: [publish.id] });
  await offline.flush();
  await cli("cache","--clear");
  const restart = workingCopy(new ApiClient(config));
  assert.deepEqual((await restart.read({ ...target, entry: "a.png" })).bytes, bytes);
  assert.equal((await restart.read({ ...target, entry: "b.png" })).deleted, true);
  assert.equal((await restart.read({ name })).bytes.toString(), "初稿");
  assert.equal((await restart.status({ id: publish.id })).needs[0], add.id);
  await restart.flush();
  const saved = await restart.wait({ id: remove.id });
  assert.equal(saved.parts[0].beforeCommit, (await w.status({ id: add.id })).commit);
  assert.equal((await w.status({ id: publish.id })).state, "confirmed");
  assert.equal((await cli("entries",target.name)).items.some(e => e.path === "b.png"), false);
});

integration("断网后未知结果只核对，已落地回执丢失和在途退出不会重放", async ({ name, config, w, save, opened, clientHome }) => {
  let writes = 0;
  const interrupted = workingCopy(new ApiClient(config, async (url, init) => {
    if (init.method !== "PUT") return fetch(url, init);
    writes++;
    await (await fetch(url, init)).text();
    throw Error("receipt lost");
  }));
  const job = await save(opened.revision, "服务端已写");
  await interrupted.flush();
  assert.equal((await w.status({ id: job.id })).state, "uncertain");
  await transaction(clientHome, db => db.exec("UPDATE work_jobs SET state='sending',deadline=1,due=0"));
  await interrupted.flush();
  assert.equal((await w.status({ id: job.id })).state, "confirmed");
  const second = await save(job.revision, "未发出");
  await transaction(clientHome, db => db.prepare("UPDATE work_jobs SET state='sending',deadline=1 WHERE id=?").run(second.id));
  await interrupted.flush();
  assert.equal((await w.status({ id: second.id })).state, "uncertain");
  assert.equal((await w.read({ name })).bytes.toString(), "未发出");
  assert.equal(writes, 1);
});

integration("版本冲突保留本地分支及服务端内容，显式合并才创建新提交", async ({ base, name, api, w, save, opened }) => {
  const a = await save(opened.revision, "本地一");
  const b = await save(a.revision, "本地二");
  await api.putText(name, undefined, "远程", base.token);
  await w.flush();
  const review = await w.inspect({ id: a.id });
  assert.equal(review.local.toString(), "本地二");
  assert.equal(review.remote.toString(), "远程");
  assert.equal((await w.status({ id: b.id })).needs[0], a.id);
  const merge = { id: a.id, remoteToken: review.remoteToken, revision: review.revision, strategy: "merge", changes: [{ text: "核对后的合并" }] };
  await assert.rejects(w.resolve({ ...merge, remoteToken: base.token }), { code: "WORK_CHANGED" });
  const next = await w.resolve(merge);
  assert.equal((await w.recover({ id: b.id })).bytes.toString(), "本地二");
  await w.wait({ id: next.id });
  assert.equal((await w.read({ name, fresh: true })).bytes.toString(), "核对后的合并");
});

integration("新凭据无法离线继承授权，撤权阻断工作读取、状态和提交", async ({ name, config, w, save, opened }) => {
  const job = await save(opened.revision, "权限草稿");
  const other = workingCopy(new ApiClient({ ...config, token: "other" }));
  await assert.rejects(other.read({ name }), { status: 401 });
  const revoked = workingCopy(new ApiClient(config, async () => Response.json({}, { status: 403 })));
  await assert.rejects(revoked.read({ name, fresh: true }), { status: 403 });
  await assert.rejects(revoked.status({ id: job.id }), { status: 403 });
  await assert.rejects(revoked.submit({ name, revision: job.revision, changes: [{ text: "拒绝" }] }), { status: 403 });
  assert.equal((await w.read({ name, fresh: true })).bytes.toString(), "权限草稿");
});

integration("内部库独立且固定宿主，进程内 CLI 离线读取已授权副本", async ({ t, cli, env, name }) => {
  const host = "工作室";
  await cli("create",host,"--kind","code");
  await cli("--scope",host,"create",name);
  const scoped = await cli("--scope",host,"work","read",name);
  assert.equal(scoped.text, "");
  t.mock.method(globalThis, "fetch", async () => { throw Error("offline"); });
  let output = "";
  assert.equal(await main(["--scope",host,"work","read",name],env,
    { stdout: { write: chunk => { output += chunk; } }, stderr: process.stderr }), 0);
  assert.equal(JSON.parse(output).revision, scoped.revision);
  await delay(1);
});
