import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ContentCache } from "../src/cache/content-store.mjs";
import { ConnectionStore } from "../src/connection/store.mjs";
import { loadHostDependency, openSkillWorkspace } from "../src/skills/sdk.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

test("宿主依赖只接受公开的包名", () => {
  assert.equal(typeof loadHostDependency("xlsx").read, "function");
  assert.equal(typeof loadHostDependency("yauzl").fromBuffer, "function");
  assert.equal(typeof loadHostDependency("playwright").chromium.connectOverCDP, "function");
  for (const name of ["../cli.mjs", "node:fs", "xlsx/package.json", "constructor", null])
    assert.throws(() => loadHostDependency(name), /宿主依赖/);
});

test("只读查询、管理员权限核对、私有上传及当前工作台绑定", { skip: missingServer }, async t => {
  const previous = process.env;
  process.env = Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith("CAPSULE_")));
  t.after(() => { process.env = previous; });
  const token = "fixture-key";
  const { application, cli, directory, clientHome } = await serverFixture(t, { token });
  const scope = "本机协作", db = "数据库", name = "资料";
  const { commit } = await cli("create", scope, "--kind", "code");
  const file = join(directory, "data.txt");
  await writeFile(file, "版本一");
  const ui = "http://127.0.0.1:5581";
  Object.assign(process.env, { CAPSULE_CLIENT_HOME: clientHome, CAPSULE_CONFIG_HOME: clientHome,
    CAPSULE_CLIENT_URL: ui, CAPSULE_SERVER_URL: application.url, CAPSULE_TOKEN: token,
    CAPSULE_SKILL_NAME: scope, CAPSULE_SKILL_STATE: directory, CAPSULE_SKILL_COMMIT: commit });
  const { local, root, startUI } = await openSkillWorkspace();
  await root.execute(["create", db, "--kind", "database"]);
  assert.equal((await root.access(db)).permission, "edit");
  await assert.rejects(local.access(db), /外层/);
  await assert.rejects(root.execute(["cap-access", db]));
  const sql = "SELECT ? AS item UNION ALL SELECT ?";
  const page = await root.query(db, { sql, params: ["甲", "乙"], offset: 1, limit: 1 });
  assert.deepEqual(page.items, [{ item: "乙" }]);
  await assert.rejects(root.query(db, { sql: "CREATE TABLE test(a)" }));
  await assert.rejects(root.query(db, { sql, text: "多余" }));
  await assert.rejects(root.query(db, { sql, signal: AbortSignal.abort() }), { name: "AbortError" });
  const head = await root.execute(["create", name, "--kind", "files"]);
  const cache = new ContentCache({ home: clientHome, serverUrl: application.url, token });
  const put = (token, cache) => root.execute(["put", name, "data.txt", file, "--token", token], { cache });
  const first = await put(head.token, false);
  assert.deepEqual(await cache.entries(name), []);
  assert.equal(await root.withContent(name, { entry: "data.txt", expectedToken: first.token, cacheStream: false },
    response => response.text()), "版本一");
  assert.deepEqual(await cache.entries(name), []);
  await writeFile(file, "版本二");
  await put(first.token, true);
  assert.deepEqual(await cache.entries(name), ["data.txt"]);
  await assert.rejects(root.execute(["read", name], { cache: false }), /put/);

  const url = "http://127.0.0.1:5535/";
  let state = directory;
  const connectionKey = new ConnectionStore(process.env).key;
  t.mock.method(globalThis, "fetch", (address, options) => {
    const target = new URL(address);
    assert.equal(target.origin, ui);
    if (target.pathname === "/ui/session")
      return Response.json({ csrfToken: "csrf", serverUrl: application.url, connectionKey });
    assert.deepEqual(JSON.parse(options.body), { name: scope, action: "skill-start" });
    return Response.json({ name: scope, state: "running", cli: { state }, session: { url }, commit, latestCommit: commit });
  });
  assert.deepEqual(await startUI(), { commit, url });
  state = join(directory, "other");
  await assert.rejects(startUI(), { code: "UI_VERSION_CHANGED" });
});
