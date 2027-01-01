import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createScopedClient, scopedApi } from "../src/api/scope.mjs";
import { ApiClient } from "../src/api/client.mjs";
import { ContentCache } from "../src/cache/content-store.mjs";
import { revalidatedContent } from "../src/cache/content.mjs";
import { readCachedOriginal } from "../src/skills/stream.mjs";
import { listenSkillUI } from "../src/skills/ui-listener.mjs";
import { saveRegistration } from "../src/skills/registry.mjs";

async function temporary(t) {
  const home = await mkdtemp(join(tmpdir(), "skill-reload-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test("同一个工作区重启复用端口，占用时只向新绑定的回环地址报告就绪", async t => {
  const state = await temporary(t);
  const context = { owner: "A", incarnation: randomUUID() };
  const start = async () => {
    const server = createServer();
    t.after(() => server.close());
    return { server, url: await listenSkillUI(server, context, state) };
  };
  const first = await start();
  await new Promise(resolve => first.server.close(resolve));
  const second = await start();
  assert.equal(first.url, second.url);
  const third = await start();
  assert.notEqual(second.url, third.url);
  assert.equal(third.server.address().address, "127.0.0.1");
  assert.equal(Number(new URL(third.url).port), third.server.address().port);
});

test("已确认的改名复用旧宿主缓存，原件每次核权，同名新库和拒绝访问不会命中", async t => {
  const config = { home: await temporary(t), serverUrl: "https://example.invalid", token: "test" };
  const name = "工程", entry = "assets/sample.blend", previous = "旧工作台";
  const data = Buffer.alloc(5 * 1024 * 1024, 32);
  const tag = '"' + createHash("sha1").update("blob " + data.length + "\0").update(data).digest("hex") + '"';
  const id = randomUUID(), cache = new ContentCache(config);
  await saveRegistration(config, { name: previous });
  const old = cache.identity(name, entry, { prefix: "/api/scopes/" + encodeURIComponent(previous), incarnation: id });
  await cache.publish(old, data, tag);
  let host = "新工作台", incarnation = id, allowed = true, downloads = 0, heads = 0, rechecks = 0;
  async function fetcher(url, { method, headers }) {
    if (!url.includes("/content?")) return Response.json({ name: host, incarnation, kinds: ["files"] });
    if (!allowed) return Response.json({ error: "denied" }, { status: 403 });
    const meta = { "X-Capsule-Scope-Incarnation": incarnation, "X-Capsule-Commit": "a".repeat(40),
      "Content-Length": String(data.length), ETag: tag };
    if (method === "HEAD") { heads++; return new Response(null, { headers: meta }); }
    if (headers.get("If-None-Match") === tag) { rechecks++; return new Response(null, { headers: meta, status: 304 }); }
    downloads++;
    return new Response(data, { headers: meta });
  }
  const read = api => readCachedOriginal(api, name, entry, {}, async (response, stats) => {
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
    return stats.source;
  });
  const first = await createScopedClient(config, host, fetcher);
  assert.equal(await read(first), "cache");
  assert.equal(await read(await scopedApi(new ApiClient(config, fetcher), host, id)), "cache");
  const current = cache.identity(name, entry, first.scope);
  assert.deepEqual(await cache.entries(name, { scope: first.scope }), [entry]);
  host = "再次更名";
  const next = await createScopedClient(config, host, fetcher);
  assert.equal(current.key, cache.identity(name, entry, next.scope).key);
  const hit = await revalidatedContent(next, name, entry);
  assert.equal(hit.cacheHit, true);
  assert.equal(rechecks, 1);
  assert.equal(heads, 2);
  assert.equal(downloads, 0);
  allowed = false;
  await assert.rejects(read(next), { status: 403 });
  allowed = true;
  incarnation = randomUUID();
  assert.equal(await read(await createScopedClient(config, host, fetcher)), "network");
  assert.equal(downloads, 1);
  assert.equal((await cache.read(old, data.length)).etag, tag);
});
