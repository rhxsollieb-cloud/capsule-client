import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeFile, readFile, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { ApiClient } from "../src/api/client.mjs";
import { ContentCache, contentLimits } from "../src/cache/content-store.mjs";
import { openSkill } from "../src/skills/sdk.mjs";
import { configuredConnection } from "../src/operations/auth.mjs";
import { createSkillClient } from "../src/skills/client.mjs";
import { main } from "../src/cli.mjs";
import { overview, workingCopy } from "../src/work/service.mjs";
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
  const cache = new ContentCache(api.config);
  const candidate = await cache.read(cache.identity(name), contentLimits.fileBytes);
  assert.equal(candidate.bytes.toString(), "删除副本");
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

integration("忙碌回执属于占用者，单次同步跳过已尝试的项并继续其他工程", async ({ name, config, api, w, save, opened, clientHome }) => {
  const other = "独立.txt";
  const base = await api.json("/api/capsules", "POST", { name: other, kind: "text", body: "原稿" });
  const first = await save(opened.revision, "本机修改");
  const next = await w.submit({ name: other, revision: base.commit, changes: [{ text: "独立修改" }] });
  await transaction(clientHome, db => db.prepare("UPDATE work_jobs SET due=? WHERE id=?").run(Date.now() + 30000, next.id));
  let attempts = 0;
  const busy = workingCopy(new ApiClient(config, async (url, init) => {
    if (init.method !== "PUT" || !url.includes(encodeURIComponent(name))) return fetch(url, init);
    attempts++;
    return Response.json({ code: "EVENT_BUSY", eventId: base.eventId }, { status: 409 });
  }));
  assert.equal((await busy.flush({ concurrency: 1 })).processed, 2);
  const pending = await w.status({ id: first.id });
  assert.equal(pending.state, "queued");
  assert.equal(pending.eventId, undefined);
  assert.equal(attempts, 1);
  assert.equal((await w.status({ id: next.id })).state, "confirmed");
  await api.putText(name, undefined, "其他操作", opened.token);
  await w.flush();
  assert.equal((await w.status({ id: first.id })).state, "conflict");
  assert.equal((await w.read({ name })).bytes.toString(), "本机修改");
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
  const transport = globalThis.fetch;
  let offline = false;
  t.mock.method(globalThis, "fetch", async (...args) => {
    if (offline) throw Error("offline");
    return transport(...args);
  });
  const session = await openSkill({ env: { ...env, CAPSULE_SKILL_NAME: host } });
  t.after(() => session.close());
  const directory = await session.work.directory();
  assert.ok(Array.isArray(directory.items));
  const scoped = await cli("--scope",host,"work","read",name);
  assert.equal(scoped.text, "");
  offline = true;
  const page = await session.work.directory();
  assert.equal(page.offline, true);
  assert.deepEqual(page.items, directory.items);
  let output = "";
  assert.equal(await main(["--scope",host,"work","read",name],env,
    { stdout: { write: chunk => { output += chunk; } }, stderr: process.stderr }), 0);
  assert.equal(JSON.parse(output).revision, scoped.revision);
  await delay(1);
});

integration("保存过程中进程退出，重启只查询真实事件和落地原件", async ({ env, clientHome, opened, save, w, cli, name, directory }) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const job = await save(opened.revision, "退出时已送达");
  const child = join(directory,"exit.mjs");
  await writeFile(child, `
    import { ApiClient } from "${new URL("../src/api/client.mjs", import.meta.url)}";
    import { configuredConnection } from "${new URL("../src/operations/auth.mjs", import.meta.url)}";
    import { workingCopy } from "${new URL("../src/work/service.mjs", import.meta.url)}";
    const api = new ApiClient(configuredConnection(), async (url, init) => {
      const response = await fetch(url, init);
      if (response.ok && init.method === "PUT") process.exit(47);
      return response;
    });
    await workingCopy(api).flush();`);
  await assert.rejects(promisify(execFile)(process.execPath, [child], { env: { ...process.env,...env } }), { code: 47 });
  assert.equal((await w.status({ id: job.id })).state, "sending");
  await transaction(clientHome, db => db.exec("UPDATE work_jobs SET deadline=0"));
  await cli("work","flush");
  assert.equal((await w.status({ id: job.id })).state, "confirmed");
  assert.equal((await cli("history",name)).items.length, 2);
});

integration("持久事件编号优先查询，跨入口撤权通知会阻止离线读取", async ({ config, name, w, save, opened, clientHome }) => {
  const job = await save(opened.revision, "事件确认");
  let eventId, queries = 0, sends = 0;
  const proxy = workingCopy(new ApiClient(config, async (url, init) => {
    if (init.method === "PUT") {
      sends++;
      eventId = (await (await fetch(url,init)).json()).eventId;
      return Response.json({ code: "RECOVERING", eventId }, { status: 503 });
    }
    if (url.endsWith("/events/" + eventId)) queries++;
    return fetch(url,init);
  }));
  await proxy.flush();
  assert.equal((await w.status({ id: job.id })).eventId, eventId);
  await transaction(clientHome, db => db.exec("UPDATE work_jobs SET due=0"));
  await proxy.flush();
  assert.equal((await w.status({ id: job.id })).state, "confirmed");
  assert.deepEqual([sends,queries], [1,1]);
  const other = new ApiClient(config, async () => Response.json({}, { status: 404 }));
  await assert.rejects(other.json(other.path(name)), { status: 404 });
  const offline = workingCopy(new ApiClient(config, async () => { throw Error("network"); }));
  await assert.rejects(offline.read({ name }), { code: "NETWORK_ERROR" });
});

integration("真实会话退出、切换、重新授权和服务端撤权", async ({ cli, directory, env, api, name }) => {
  const { Authentication } = await import("../src/operations/auth.mjs");
  const passwordFile = join(directory, "password");
  const password = "integration-password-1234";
  await writeFile(passwordFile,password,{mode:0o600});
  const auth = new Authentication({ env: { ...env, CAPSULE_TOKEN: "" } });
  for (const username of ["first.user","second.user"])
    await cli("user-create", username, "--role","editor","--username",username,"--password-file",passwordFile);
  const login = async username => {
    await auth.login({ username, password });
    return workingCopy(auth.api());
  };
  const a = await login("first.user");
  const { revision } = await a.read({ name });
  const job = await a.submit({ name, revision, changes: [{ text: "个人草稿" }] });
  await auth.logout();
  await assert.rejects(a.read({ name }), { code: "WORK_ACCESS" });
  const b = await login("second.user");
  assert.equal((await b.status()).total, 0);
  assert.equal((await b.read({ name })).bytes.toString(), "初稿");
  await assert.rejects(b.status({ id: job.id }), { status: 404 });
  const again = await login("first.user");
  assert.equal((await again.read({ name })).bytes.toString(), "个人草稿");
  const access = api.path(name,"access");
  const current = await api.json(access);
  await api.json(access,"PUT",{ revision: current.revision,permission:"none" });
  await again.flush();
  await assert.rejects(again.read({ name }), { status: 404 });
  assert.equal((await cli("read",name)).body, "初稿");
});

integration("回环桥拒绝跨站，工作台重启后自行恢复内部库上传", async ({ t, cli, config, name }) => {
  const { createUiApplication } = await import("../src/ui/application.mjs");
  const scope = "画室";
  await cli("create",scope,"--kind","code");
  await cli("--scope",scope,"create",name);
  const context = await cli("--scope",scope,"work","context");
  const open = async () => {
    const app = createUiApplication({ config, port: 0 });
    await app.start();
    const { csrfToken } = await (await fetch(app.url + "/ui/session")).json();
    const request = (body, origin = app.url) => fetch(app.url + "/ui/action", { method: "POST",
      headers: { Origin: origin, "Content-Type":"application/json","X-Capsule-Session":csrfToken }, body: JSON.stringify(body) });
    return { app, request };
  };
  const first = await open();
  const call = (operation,input) => first.request({ action:"work",scope,incarnation:context.incarnation,operation,input }).then(r => r.json());
  assert.equal((await first.request({ action: "work-overview" },"https://elsewhere.invalid")).status,403);
  const { revision } = await call("read",{ name });
  const item = await call("submit",{ name,revision,changes:[{text:"重启后确认"}] });
  assert.equal(item.state,"queued");
  await first.app.close();
  const next = await open();
  t.after(() => next.app.close());
  let confirmed;
  for (let i=0; i<60; i++) {
    const page = await (await next.request({ action:"work-overview" })).json();
    if (page.total === 0) { confirmed = true; break; }
    await delay(100);
  }
  assert.ok(confirmed);
  const opened = await (await next.request({ action: "work-overview", opened: true })).json();
  assert.ok(opened.opened.some(item => item.scope === scope && item.name === name && item.incarnation === context.incarnation));
  assert.equal((await cli("--scope",scope,"read",name)).body,"重启后确认");
});

test("空闲工作台查询不创建客户端目录或新数据库", { skip: missingServer }, async t => {
  const { clientHome, application } = await serverFixture(t);
  const api = new ApiClient({ serverUrl: application.url, token: "integration-only-token", home: clientHome });
  assert.equal((await overview(api)).total, 0);
  await assert.rejects(stat(clientHome), { code: "ENOENT" });
});

integration("多原件冲突保留所有分片，显式采用远程内容后阻断依赖", async ({ api, w, name }) => {
  const target = { name: "素材", project: "合稿" };
  const manifest = { name, project: target.project };
  const head = await api.json("/api/capsules", "POST", { name: target.name, kind: "files" });
  const { revision } = await w.stat(target);
  const group = await w.submit({ ...target, revision, changes: [
    { entry: "first", text: "一" }, { entry: "second", text: "二" },
  ] });
  const dependent = await w.submit({ ...manifest, revision: (await w.stat(manifest)).revision,
    changes: [{ text: "导入" }], after: [group.id] });
  await api.putText(target.name, "first", "服务端", head.token);
  await w.flush();
  const review = await w.inspect({ id: group.id, entry: "first" });
  assert.deepEqual(review.entries.sort(), ["first", "second"]);
  assert.equal(review.remote.toString(), "服务端");
  await w.resolve({ id: group.id, strategy: "remote", revision: review.revision, remoteToken: review.remoteToken });
  assert.equal((await w.recover({ id: group.id, pos: 1 })).bytes.toString(), "二");
  assert.equal((await w.status({ id: dependent.id })).code, "DEPENDENCY_DISCARDED");
  assert.equal((await w.read({ ...target, entry: "first" })).bytes.toString(), "服务端");
});
