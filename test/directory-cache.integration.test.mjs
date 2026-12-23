import assert from "node:assert/strict";
import test from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { readSkillDirectory, whereSkillCapsule } from "../src/cli.mjs";
import { withClientDatabase } from "../src/storage/database.mjs";
import { performAction } from "../src/ui/actions.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

const options = { skip: missingServer, timeout: 60000 };
const token = "directory-test-only";

async function fixture(t) {
  const previous = process.env;
  process.env = { ...previous };
  t.after(() => { process.env = previous; });
  for (const key of Object.keys(process.env)) if (key.startsWith("CAPSULE_")) delete process.env[key];
  const { application, cli, clientHome } = await serverFixture(t, { token });
  Object.assign(process.env, {
    CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome,
    CAPSULE_SERVER_URL: application.url, CAPSULE_TOKEN: token,
  });
  const api = new ApiClient({ home: clientHome, serverUrl: application.url, token });
  const requests = [];
  application.server.on("request", (req, res) => {
    const call = { conditional: req.headers["if-none-match"] };
    requests.push(call);
    res.once("finish", () => { call.status = res.statusCode; });
  });
  return { application, cli, clientHome, api, requests };
}

test("CLI、工作台和 Skill 共用同一目录分页与位置缓存，按名读取在搬迁后重新定位", options, async t => {
  const { application, cli, api, requests } = await fixture(t);
  const { capsules, mounts } = application;
  const name = "素材库", path = "/" + name;
  for (const folder of [name, "新位置"]) {
    await capsules.create({ name: folder });
    mounts.mount({ name: folder, path: "/" + folder });
  }
  const item = await capsules.create({ name: "A.txt" });
  await capsules.create({ name: "B.txt" });
  for (const child of [item.name, "B.txt"]) mounts.mount({ name: child, path: path + "/" + child });

  const page = { limit: 1, offset: 0 };
  const list = await cli("ls", path, "--limit", "1", "--offset", "0");
  const location = await cli("where", name, "--limit", "1");
  assert.equal(list.nextOffset, 1);
  assert.deepEqual(await performAction(api, { action: "ls", path, ...page }), list);
  assert.deepEqual(await performAction(api, { action: "where", name, limit: 1 }), location);
  assert.deepEqual(await whereSkillCapsule(name, { limit: 1 }), location);
  assert.deepEqual(await readSkillDirectory({ name, ...page }), { ...list, path, cacheHit: true });
  assert.deepEqual(requests.map(r => r.status), [200, 200, 304, 304, 304, 304]);

  const second = await readSkillDirectory({ path, limit: 1, offset: list.nextOffset });
  assert.equal(second.cacheHit, false);
  assert.equal(second.items[0].name, "B.txt");
  const changed = await capsules.update(item.name, { token: item.token, description: "新简介" });
  const fresh = await readSkillDirectory({ path, ...page });
  assert.equal(fresh.cacheHit, false);
  assert.equal(fresh.items[0].description, "新简介");
  assert.equal(fresh.items[0].commit, changed.commit);
  assert.equal((await readSkillDirectory({ path, limit: 1, offset: 1 })).cacheHit, true);

  const to = "/新位置/" + name;
  mounts.move({ path, to, token: mounts.position(path).token });
  requests.length = 0;
  const moved = await readSkillDirectory({ name, ...page });
  assert.equal(moved.path, to);
  assert.equal(moved.items[0].path, to + "/A.txt");
  assert.deepEqual(requests.map(r => r.status), [404, 200, 200]);
  assert.equal((await readSkillDirectory({ name, ...page })).cacheHit, true);
  assert.deepEqual(requests.map(r => r.status), [404, 200, 200, 304]);
});

test("目录页损坏后重新取回，凭据切换和同一凭据撤销都不能绕过在线重验", options, async t => {
  const { application, clientHome, requests } = await fixture(t);
  const { access, capsules, mounts } = application;
  const admin = access.authenticate({ headers: { authorization: "Bearer " + token } });
  const { user } = access.createUser(admin, { name: "目录读者", role: "editor" });
  const issued = access.createCredential(admin, { userId: user.id, label: "目录测试" });
  await capsules.create({ name: "目录" });
  mounts.mount({ name: "目录", path: "/目录" });
  const first = await readSkillDirectory({ path: "/" });
  assert.equal(first.items[0].name, "目录");
  await withClientDatabase(clientHome, db => {
    assert.equal(db.prepare("UPDATE directory_pages SET payload='damaged'").run().changes, 1);
  });
  assert.deepEqual(await readSkillDirectory({ path: "/" }), first);
  assert.equal(requests.at(-1).conditional, undefined);
  assert.equal((await readSkillDirectory({ path: "/" })).cacheHit, true);

  process.env.CAPSULE_TOKEN = issued.token;
  assert.equal((await readSkillDirectory({ path: "/" })).cacheHit, false);
  assert.equal(requests.at(-1).conditional, undefined);
  assert.equal((await readSkillDirectory({ path: "/" })).cacheHit, true);
  access.revokeCredential(admin, issued.credential.id, { revision: 1 });
  await assert.rejects(readSkillDirectory({ path: "/" }), { status: 401 });
  assert.ok(requests.at(-1).conditional);
  assert.equal(requests.at(-1).status, 401);
});

test("老服务端始终返回 200 时使用本次授权列表，断网或 304 版本异常时拒绝旧页", options, async t => {
  const { api } = await fixture(t);
  const input = { action: "ls", path: "/" };
  const item = { name: "说明.md", kind: "markdown", path: "/说明.md", hasChildren: false };
  api.fetcher = async () => Response.json({ items: [item], total: 1, nextOffset: null });
  assert.deepEqual((await performAction(api, input)).items, [item]);
  api.fetcher = async () => Response.json({ items: [], total: 0, nextOffset: null });
  assert.deepEqual((await performAction(api, input)).items, []);
  api.fetcher = async () => new Response(null, { status: 304, headers: { ETag: '"wrong-tag"' } });
  await assert.rejects(performAction(api, input), { code: "INVALID_RESPONSE" });
  api.fetcher = async () => { throw new Error("测试断网"); };
  await assert.rejects(performAction(api, input), { code: "NETWORK_ERROR" });
});
