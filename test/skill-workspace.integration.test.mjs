import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import { withSkillContentStream } from "../src/skills/stream.mjs";
import { openSkill, openSkillWorkspace, createSkillClient, createMarkdownParser, readRequestBody } from "../src/skills/sdk.mjs";
import { serverFixture, missingServer } from "./serverFixture.mjs";

test("共享请求按实际字节限流，Markdown 渲染规则只属于当前调用方", async () => {
  assert.deepEqual(await readRequestBody(Readable.from(["图", Buffer.from("A")]), 4), Buffer.from("图A"));
  await assert.rejects(readRequestBody(Readable.from(["图", "A"]), 3), { status: 413, code: "BODY_TOO_LARGE" });
  await assert.rejects(readRequestBody(Readable.from([]), Infinity), RangeError);
  const first = createMarkdownParser();
  first.renderer.rules.image = () => "私有规则";
  const next = createMarkdownParser();
  assert.doesNotMatch(next.render("![图](a.jpg)"), /私有规则/);
  assert.match(next.render("<script>x</script>"), /&lt;script&gt;/);
});

test("公共 SDK 在同一会话核对内外库、位置、协作与正式提交", { skip: missingServer }, async t => {
  const { application, cli, clientHome } = await serverFixture(t);
  const scope = "测试工具", name = "同名.md";
  await cli("create", scope, "--kind", "code", "--into", "/");
  await cli("create", name, "--kind", "markdown", "--into", "/");
  const env = { CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome, CAPSULE_SERVER_URL: application.url,
    CAPSULE_TOKEN: "integration-only-token", CAPSULE_SKILL_NAME: scope };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const { local, root, work, incarnation } = await openSkillWorkspace();
  assert.equal((await work.context()).incarnation, incarnation);
  const initial = await local.list("/");
  assert.equal(initial.total, 0);
  await local.execute(["create", name, "--kind", "markdown", "--into", "/", "--body", "-"], { input: "内部正文" });
  assert.equal((await local.list("/")).total, 1);
  assert.equal((await local.where(name)).items[0].path, "/" + name);
  const entry = "README.md";
  const head = await local.stat(name);
  const contents = await local.entries(name, { directory: "", limit: 1 });
  assert.equal(contents.commit, head.commit);
  assert.equal(contents.items[0].path, entry);
  assert.throws(() => local.entries(name, { scope: "其他" }), /固定/);
  await assert.rejects(local.execute(["--scope", "其他", "list"]));
  await assert.rejects(local.execute(["run", "其他"]));
  assert.notEqual(await root.readText(name), "内部正文");
  assert.equal(await local.withContent(name, { entry, expectedToken: head.token }, res => res.text()), "内部正文");
  const session = { name, clientId: randomUUID(), sessionId: randomUUID() };
  await local.activity.heartbeat({ ...session, scope: "content", dirty: false, entry });
  assert.equal((await local.activity.read({ name })).editors.length, 1);
  assert.ok((await local.activity.me()).principal);
  await local.activity.release(session);
  assert.equal((await local.activity.read({ name })).editors.length, 0);
  assert.equal((await work.read({ name, entry })).bytes.toString(), "内部正文");
  await assert.rejects(local.withLease(name, async () => { throw Error("保留草稿"); }), /保留草稿/);
  await local.withLease(name, async (lease, verify) => {
    verify();
    await local.execute(["write", name, "--entry", entry, "--token", head.token, "--body", "-", "--lease", lease], { input: "正式" });
  });
  await assert.rejects(local.withContent(name, { entry, expectedToken: head.token }, res => res.text()), { status: 409 });
  const state = await work.read({ name, entry });
  assert.equal(state.bytes.toString(), "正式");
  const saved = await work.submit({ name, revision: state.revision, changes: [{ entry, text: "新正文" }] });
  assert.match(saved.revision, /^local:/);
  const receipt = await work.wait({ id: saved.id });
  assert.equal(receipt.state, "confirmed");
  assert.equal((await local.list("/")).items[0].commit, receipt.commit);
  assert.equal(await local.readText(name), "新正文");
  const bundle = "工程";
  await local.execute(["create", bundle, "--kind", "files", "--into", "/"]);
  const start = await work.stat({ name: bundle });
  const manifest = { entry: "assets/doc.json", text: '{"rows":[1]}' };
  const target = { name: bundle, revision: start.revision, manifest };
  assert.throws(() => work.submitManifest({ ...target, attachments: [manifest] }), /清单/);
  const edit = await work.submitManifest({ ...target, attachments: [{ entry: "assets/file.txt", text: "附件" }] });
  const query = { name: bundle, entry: manifest.entry };
  const first = await work.readJSON(query);
  first.value.rows[0] = 3;
  assert.deepEqual((await work.readJSON(query)).value.rows, [1]);
  assert.equal((await work.readJSON({ ...query, since: edit.revision })).unchanged, true);
  await assert.rejects(work.readJSON({ ...query, revision: start.revision }), { code: "WORK_CHANGED" });
  const done = await work.wait({ id: edit.id });
  assert.deepEqual(done.parts.map(p => p.entry), ["assets/file.txt", manifest.entry]);
  assert.equal((await work.readJSON(query)).revision, done.commit);
  await assert.rejects(work.readJSON({ ...query, entry: "../escape", since: done.commit }));
  const skill = await openSkill();
  try {
    const state = await skill.work.readJSON(query);
    assert.deepEqual(state.value, { rows: [1] });
    const queued = await skill.work.submitManifest({ name: bundle, revision: state.revision,
      manifest: { entry: manifest.entry, text: '{"rows":[2]}' } });
    assert.equal((await skill.work.wait({ id: queued.id })).state, "confirmed");
    assert.deepEqual((await work.readJSON(query)).value, { rows: [2] });
  } finally {
    await skill.close();
  }
  await assert.rejects(skill.work.readJSON(query), /会话已关闭/);
  process.env.CAPSULE_TOKEN = "other-account";
  await assert.rejects(local.stat(bundle), { status: 403 });
  await assert.rejects(root.list("/"), { status: 403 });
  await assert.rejects(work.context(), { status: 403 });
});

test("原有流接口与新 SDK 均在连接前拒绝多段请求", () => {
  const options = { range: "bytes=0-1,5-6" };
  assert.throws(() => withSkillContentStream("图片", undefined, options, () => {}), { status: 416 });
  assert.throws(() => createSkillClient().withContent("图片", options, () => {}), { status: 416 });
});
