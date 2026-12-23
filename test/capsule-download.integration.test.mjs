import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import yauzl from "yauzl";
import { ApiClient } from "../src/api/client.mjs";
import { synchronize } from "../src/cache/sync.mjs";
import { mountCapsule, positionMount } from "../src/operations/mounts.mjs";
import { createUiApplication } from "../src/ui/application.mjs";
import { downloadItems } from "../web/downloads.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

async function setup(t) {
  const { application, clientHome, directory } = await serverFixture(t);
  const config = { home: clientHome, serverUrl: application.url, token: "integration-only-token" };
  const reads = [];
  const api = new ApiClient(config, async (url, init) => {
    const response = await fetch(url, init);
    if (new URL(url).pathname.endsWith("/content")) reads.push([init.method, response.status]);
    return response;
  });
  const ui = await createUiApplication({ config, api, port: 0 }).start();
  t.after(() => ui.close());
  const { csrfToken } = await (await fetch(ui.url + "/ui/session")).json();
  const get = (url) => fetch(ui.url + url, { headers: { "X-Capsule-Session": csrfToken } });
  return { ui, api, get, reads, directory, caps: application.capsules };
}

async function unzip(response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "application/zip");
  const archive = await yauzl.fromBufferPromise(Buffer.from(await response.arrayBuffer()), { lazyEntries: true });
  const files = new Map();
  for await (const entry of archive.eachEntry()) {
    assert.ok(!files.has(entry.fileName));
    files.set(entry.fileName, await buffer(await archive.openReadStreamPromise(entry)));
  }
  return files;
}

test("HTML 可下载入口原件，ZIP 保留根部 index.html 和页面的相对资源路径", { skip: missingServer }, async (t) => {
  const { caps, get } = await setup(t);
  const body = '<script src="assets/page.js"></script>';
  const cap = await caps.create({ name: "页面", kind: "html", body });
  const script = "document.title = '页面';";
  await caps.write(cap.name, { entry: "assets/page.js", body: script, token: cap.token });
  const [entry, archive] = downloadItems(cap);
  assert.equal(entry.download, "index.html");
  assert.equal(await (await get(entry.href)).text(), body);
  const files = await unzip(await get(archive.href));
  assert.equal(files.get("页面/index.html").toString(), body);
  assert.equal(files.get("页面/assets/page.js").toString(), script);
});

test("按虚拟位置打包，保留多挂载、正文、附件和其他目录内的 README，隔离未选分支", { skip: missingServer }, async (t) => {
  const { ui, api, caps, get, reads, directory } = await setup(t);
  const root = await caps.create({ name: "课程.md", kind: "markdown", body: "总述" });
  const branch = await caps.create({ name: "分组", kind: "files" });
  const lesson = await caps.create({ name: "第一讲", kind: "markdown", body: "![图](assets/图片.png)" });
  const file = join(directory, "file");
  const pixels = Buffer.from([0, 127, 255, 2]);
  await writeFile(file, pixels);
  await caps.putFile(lesson.name, "assets/图片.png", file, lesson.token);
  await caps.putFile(branch.name, "README.md", file, branch.token);
  const path = "/" + root.name;
  for (const location of [path, path + "/分组", path + "/第一讲", path + "/分组/第一讲", "/第一讲"])
    await mountCapsule(api, { path: location, name: location.split("/").at(-1) });
  const position = await positionMount(api, path);
  const archive = "/ui/archive?" + new URLSearchParams({ name: root.name, path, position: position.token });
  assert.equal((await fetch(ui.url + archive)).status, 403);
  const items = downloadItems({ ...root, path }, "README.md", () => "merge");
  assert.equal(items.at(-1).action(), "merge");
  for (const [cap, title] of [[root, root.name], [lesson, "第一讲.md"], [branch, "README.md"]]) {
    const original = downloadItems(cap, "README.md")[0];
    assert.equal(original.download, title);
    const response = await get(original.href);
    assert.equal(response.status, 200);
    assert.ok(decodeURIComponent(response.headers.get("content-disposition")).endsWith("''" + title));
    await response.arrayBuffer();
  }
  const first = await get(archive);
  assert.ok(decodeURIComponent(first.headers.get("content-disposition")).endsWith("''课程.zip"));
  const files = await unzip(first);
  assert.equal(files.size, 6);
  assert.equal(files.get("课程/课程.md").toString(), "总述");
  assert.deepEqual(files.get("课程/分组/README.md"), pixels);
  for (const prefix of ["课程/第一讲/", "课程/分组/第一讲/"]) {
    assert.equal(files.get(prefix + "第一讲.md").toString(), "![图](assets/图片.png)");
    assert.deepEqual(files.get(prefix + "assets/图片.png"), pixels);
  }
  reads.length = 0;
  const filtered = await unzip(await get(archive + "&filter=" + encodeURIComponent("第一讲")));
  assert.equal(filtered.size, 4);
  assert.ok(filtered.has("课程/分组/第一讲/第一讲.md"));
  assert.deepEqual(reads, Array(4).fill(["GET", 304]));
  const single = await unzip(await get(items.find((item) => item.label === "下载胶囊 ZIP").href));
  assert.deepEqual([...single.keys()], ["课程.md"]);
  const other = await caps.create({ name: "另一讲.txt", kind: "text", body: "新增" });
  await mountCapsule(api, { path: path + "/" + other.name, name: other.name });
  assert.equal((await get(archive)).status, 409);
  const collision = await caps.create({ name: "第一讲.md", kind: "files", body: "不同胶囊" });
  await mountCapsule(api, { path: path + "/" + collision.name, name: collision.name });
  const current = await positionMount(api, path);
  const rejected = await get(archive.replace(position.token, current.token));
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /目录重名/u);
});

test("单件与 ZIP 优先用已同步的大文件，核对权限、摘要和脏缓存", { skip: missingServer }, async (t) => {
  const { api, caps, get, reads, directory } = await setup(t);
  const cap = await caps.create({ name: "课堂.wav", kind: "audio" });
  const source = join(directory, "recording");
  const bytes = Buffer.alloc(16 * 1024 * 1024 + 32, 7);
  await writeFile(source, bytes);
  await caps.putFile(cap.name, undefined, source, cap.token);
  const synced = await synchronize(api, cap.name);
  const original = downloadItems(cap)[0].href;
  const response = await get(original);
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  const files = await unzip(await get("/ui/archive?name=" + encodeURIComponent(cap.name)));
  assert.deepEqual(files.get(cap.name), bytes);
  assert.deepEqual(reads, [["HEAD", 200], ["HEAD", 200]]);
  const dirty = join(synced.repository, cap.name);
  await writeFile(dirty, Buffer.alloc(bytes.length, 9));
  assert.deepEqual(Buffer.from(await (await get(original)).arrayBuffer()), bytes);
  assert.deepEqual(reads.at(-1), ["GET", 200]);
  api.config.token = "revoked";
  assert.equal((await get(original)).status, 401);
});
