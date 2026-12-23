import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { scopedApi } from "../src/api/scope.mjs";
import { ContentCache } from "../src/cache/content-store.mjs";
import { revalidatedContent } from "../src/cache/content.mjs";
import { refreshExisting } from "../src/cache/refresh.mjs";
import { saveCachedVersion } from "../src/cache/metadata.mjs";
import { cacheDirectory } from "../src/cache/sync.mjs";

test("内部库和外层原件共享全局 LRU 额度，身份隔离不额外扩容", async t => {
  const home = await mkdtemp(join(tmpdir(), "capsule-scope-lru-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = { serverUrl: "https://scope.invalid", home };
  assert.deepEqual(new ContentCache(config).limits, {
    fileBytes: 16 * 1024 * 1024, streamBytes: 8 * 1024 ** 3, totalBytes: 100_000_000_000, entries: 1_000_000,
  });
  const cache = new ContentCache(config, { fileBytes: 4, totalBytes: 8, entries: 2 });
  const outer = cache.identity("sample");
  const scoped = () => cache.identity("sample", undefined, { prefix: "/api/scopes/test", incarnation: randomUUID() });
  const a = scoped(), b = scoped();
  const bytes = Buffer.from("test");
  const etag = '"' + createHash("sha1").update("blob 4\0test").digest("hex") + '"';
  await cache.publish(outer, bytes, etag);
  await cache.publish(a, bytes, etag);
  await cache.read(outer, 4);
  await cache.publish(b, bytes, etag);
  assert.equal(await cache.read(a, 4), undefined);
  assert.deepEqual((await cache.read(outer, 4)).bytes, bytes);
  assert.deepEqual((await cache.read(b, 4)).bytes, bytes);
});

test("内部库原件按服务端、宿主和身份隔离，重验命中零正文且不读取同名外层同步文件", async t => {
  const home = await mkdtemp(join(tmpdir(), "capsule-scope-http-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const content = Buffer.alloc(128 * 1024, 0x78);
  const etag = '"' + createHash("sha256").update("blob " + content.length + "\0").update(content).digest("hex") + '"';
  const scopeHeader = "x-capsule-scope-incarnation";
  const requests = [];
  let transferred = 0;
  async function serve() {
    const server = createServer((req, res) => {
      const scope = req.headers[scopeHeader];
      assert.equal(req.headers.authorization, "Bearer employee");
      assert.equal(req.method, "GET", "内部库不得对外层 Git 文件发送 HEAD");
      assert.match(req.url, /^\/api\/scopes\//u);
      requests.push(req.headers["if-none-match"]);
      res.setHeader(scopeHeader, scope);
      res.setHeader("ETag", etag);
      res.setHeader("X-Capsule-Token", "token-" + requests.length);
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      transferred += content.length;
      res.setHeader("Content-Length", content.length);
      res.end(content);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => server.close(resolve)));
    return { serverUrl: "http://127.0.0.1:" + server.address().port, home, token: "employee" };
  }
  const first = await serve(), second = await serve();
  const name = "workspace.md", host = "Print Seed", incarnation = randomUUID();
  const cache = new ContentCache(first);
  await cache.publish(cache.identity(name), content, etag);
  const repo = join(cacheDirectory(first, name), "repository");
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, "README.md"), content);
  await saveCachedVersion(first, { name, kind: "markdown", commit: "a".repeat(40) }, repo);

  async function query(config, parent, id, entry, hit) {
    const api = await scopedApi(new ApiClient(config), parent, id);
    const { response, cacheHit } = await revalidatedContent(api, name, entry, { allowStreaming: true });
    assert.equal(cacheHit, hit);
    assert.equal(response.headers.get("X-Capsule-Token"), "token-" + requests.length);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);
  }
  await query(first, host, incarnation, "README.md", false);
  await query(first, host, incarnation, undefined, true);
  assert.equal(transferred, content.length);
  await query(first, "Other", incarnation, "README.md", false);
  await query(first, host, randomUUID(), "README.md", false);
  await query(second, host, incarnation, "README.md", false);
  await query(first, host, incarnation, "README.md", true);
  assert.deepEqual(requests, [undefined, etag, undefined, undefined, undefined, etag]);
  assert.equal(transferred, 4 * content.length);

  // Git homes differ, while the shared body cache only refreshes entries
  // for the exact host and incarnation that performed the write.
  const api = await scopedApi(new ApiClient(first), host, incarnation);
  assert.notEqual(api.config.home, first.home);
  assert.deepEqual(await cache.entries(name), [undefined]);
  assert.deepEqual(await cache.entries(name, { scope: api.scope }), ["README.md"]);
  const another = await scopedApi(new ApiClient(first), host, randomUUID());
  await revalidatedContent(another, name, "other.png");
  await refreshExisting(api, { name }, (_key, error) => assert.fail(error));
  assert.equal(requests.length, 8);
  assert.deepEqual(requests.slice(-2), [undefined, etag]);
  assert.equal(transferred, 5 * content.length);
});

test("内部库流式读取可重验当前内部仓库的 Git 副本，换库后不得复用", async t => {
  const home = await mkdtemp(join(tmpdir(), "capsule-scope-git-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bytes = Buffer.from("inner");
  const etag = '"' + createHash("sha1").update("blob 5\0inner").digest("hex") + '"';
  const requests = [], name = "sample.md", host = "Print Seed", incarnation = randomUUID();
  const outer = new ApiClient({ home, serverUrl: "https://scope.invalid" }, async (_url, { headers, method }) => {
    const id = headers.get("X-Capsule-Scope-Incarnation");
    requests.push([id, method]);
    return new Response(method === "HEAD" ? null : bytes, { headers: {
      ETag: etag, "Content-Length": String(bytes.length), "X-Capsule-Scope-Incarnation": id,
    } });
  });
  const api = await scopedApi(outer, host, incarnation);
  const repo = join(cacheDirectory(api.config, name), "repository");
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, "README.md"), bytes);
  await saveCachedVersion(api.config, { name, kind: "markdown", commit: "a".repeat(40) }, repo);
  const other = await scopedApi(outer, host, randomUUID());
  for (const client of [api, other]) {
    const { response, cacheHit } = await revalidatedContent(client, name, "README.md", { allowStreaming: true });
    assert.equal(cacheHit, client === api);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }
  assert.deepEqual(requests, [[incarnation, "HEAD"], [other.scope.incarnation, "GET"]]);
});
