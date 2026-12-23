import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { createUiApplication } from "../src/ui/application.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

async function previewFixture(t) {
  const token = "test-preview-only";
  const { clientHome, application } = await serverFixture(t, { token });
  const config = { home: clientHome, serverUrl: application.url, officeEditorUrl: "http://127.0.0.1:8081", token };
  const api = new ApiClient(config);
  const ui = createUiApplication({ config, api, port: 0 });
  await ui.start();
  t.after(() => ui.close());
  const { csrfToken } = await (await fetch(ui.url + "/ui/session")).json();
  const action = async (data, status = 200) => {
    const response = await fetch(ui.url + "/ui/action", {
      method: "POST", headers: { Origin: ui.url, "X-Capsule-Session": csrfToken, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const name = "预览测试.html";
  const created = await api.json("/api/capsules", "POST", { name, kind: "html" });
  const open = { action: "html-open", name, entry: "index.html", token: created.token };
  assert.deepEqual(await action(open), { empty: true });
  const files = {
    "index.html": '<link rel="stylesheet" href="./style.css"><script type="module" src="js/app.mjs"></script>',
    "style.css": "body { color: red }", "js/app.mjs": 'fetch("./data.json")', "data.json": '{"ok":true}',
    "pages/内容 #1.htm": '<a href="../index.html">首页</a>', "pages/index.html": "子页面",
    "assets/font.woff2": "samplefont",
  };
  const entries = Object.entries(files).map(([entry, text]) => ({ entry, base64: Buffer.from(text).toString("base64") }));
  const saved = await api.json(api.path(name, "write"), "POST", { token: created.token, entries });
  open.token = saved.token;
  return { ui, api, csrfToken, open, files, action };
}

test("HTML 预览通过独立来源提供同一版本的多页面、模块、样式、JSON 和范围访问", { skip: missingServer }, async t => {
  const { ui, api, csrfToken, open, files, action } = await previewFixture(t);
  const preview = await action(open);
  const root = new URL("./", preview.url).href;
  assert.notEqual(new URL(root).origin, ui.url);
  assert.match(root, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/);
  for (const secret of [csrfToken, api.config.token, open.token]) assert.equal(JSON.stringify(preview).includes(secret), false);
  const page = await fetch(preview.url);
  const policy = page.headers.get("content-security-policy");
  for (const rule of ["sandbox allow-scripts", "default-src 'none'", "form-action 'none'", "base-uri 'none'",
    "connect-src " + root, "frame-ancestors " + ui.url, "script-src 'unsafe-inline' " + root]) assert.ok(policy.split("; ").includes(rule), rule);
  assert.doesNotMatch(policy, /allow-same-origin|unsafe-eval/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal(page.headers.get("x-capsule-token"), null);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(page.headers.get("content-type"), /^text\/html/);
  assert.equal(await page.text(), files["index.html"]);
  for (const [path, mime] of [["style.css", "text/css"], ["js/app.mjs", "text/javascript"], ["data.json", "application/json"],
    ["pages/内容 #1.htm", "text/html"], ["assets/font.woff2", "font/woff2"]]) {
    const target = new URL(path.split("/").map(encodeURIComponent).join("/") + "?v=2", root);
    const reply = await fetch(target, { headers: { Origin: "null" } });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("content-type").split(";")[0], mime);
    assert.equal(reply.headers.get("access-control-allow-origin"), "*");
    assert.equal(reply.headers.get("access-control-allow-credentials"), null);
    assert.equal(await reply.text(), files[path]);
  }
  assert.equal(await (await fetch(root + "pages/")).text(), "子页面");
  const partial = await fetch(root + "assets/font.woff2", { headers: { Range: "bytes=1-4" } });
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), "ampl");
  assert.equal((await action({ action: "html-renew", id: preview.id })).active, true);
  const normal = await fetch(ui.url + "/ui/content?name=" + encodeURIComponent(open.name) + "&entry=index.html",
    { headers: { "X-Capsule-Session": csrfToken } });
  assert.match(normal.headers.get("content-disposition"), /^attachment/);
  assert.equal(await normal.text(), files["index.html"]);
  const draft = await action({ ...open, body: "<p>未保存</p>" });
  assert.notEqual(preview.id, draft.id);
  assert.equal(await (await fetch(draft.url)).text(), "<p>未保存</p>");
  assert.equal((await api.json(api.path(open.name, "read"))).body, files["index.html"]);
  await api.json(api.path(open.name, "write"), "POST", { token: open.token, entry: "data.json", body: "{}" });
  await action({ action: "html-check", id: preview.id }, 409);
  for (const url of [preview.url, draft.url, root + "data.json", root + "style.css"]) {
    const stale = await fetch(url);
    assert.equal(stale.status, 409);
    assert.match(await stale.text(), /版本/);
  }
  await action(open, 409);
});

test("HTML SDK 仅通过有效预览地址提供本地脚本，权限变更和关闭期间的检查均拒绝", { skip: missingServer }, async t => {
  const { api, csrfToken, open, action } = await previewFixture(t);
  const path = "__capsule__/sdk.js";
  const { token } = await api.json(api.path(open.name, "write"), "POST", {
    token: open.token, entry: path, body: "console.log('custom file')",
  });
  const { url, id } = await action({ ...open, token });
  const script = new URL(path, url);
  const expected = await readFile(new URL("../src/ui/html-sdk.js", import.meta.url), "utf8");
  for (const method of ["GET", "HEAD"]) {
    const response = await fetch(script, { method, headers: { Origin: "null" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/javascript/);
    assert.equal(response.headers.get("content-length"), String(Buffer.byteLength(expected)));
    assert.equal(response.headers.get("x-capsule-token"), null);
    assert.equal(response.headers.get("access-control-allow-credentials"), null);
    const text = await response.text();
    assert.equal(text, method === "GET" ? expected : "");
    for (const secret of [csrfToken, api.config.token, token, id]) assert.equal(text.includes(secret), false);
  }
  assert.equal((await fetch(new URL("/" + path, url))).status, 404);
  assert.equal((await fetch(script, { method: "POST" })).status, 405);
  const check = { action: "html-check", id };
  assert.deepEqual(await action(check), { active: true });
  const record = await api.json(api.path(open.name));
  const revoked = t.mock.method(api, "json", async () => ({ ...record, permissions: { read: false } }));
  await action(check, 403);
  revoked.mock.restore();
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  t.mock.method(api, "json", () => { started.resolve(); return pending.promise; });
  const checking = action(check, 410);
  assert.equal(await Promise.race([started.promise, checking]), undefined, "检查必须重新读取源 cap");
  try { await action({ action: "html-close", id }); }
  finally { pending.resolve(record); }
  await checking;
  await action(check, 410);
  assert.equal((await fetch(script)).status, 404);
});

test("只有 HTML 类型能申请预览，撤销和身份变更会关闭临时地址", { skip: missingServer }, async t => {
  const { ui, api, csrfToken, open, action } = await previewFixture(t);
  const other = await api.json("/api/capsules", "POST", { name: "原件.html", kind: "text", body: "原件" });
  await action({ ...open, name: other.name, token: other.token }, 403);
  await action({ ...open, entry: "data.json" }, 400);
  const { url, id } = await action(open);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
  assert.equal((await fetch(url, { headers: { Origin: "https://example.invalid" } })).status, 403);
  assert.equal((await fetch(new URL("/ui/session", url))).status, 404);
  assert.equal((await fetch(new URL("%2e%2e%2fother", url))).status, 400);
  assert.equal((await action({ action: "html-close", id })).active, false);
  assert.equal((await fetch(url)).status, 404);
  await action({ action: "html-renew", id }, 410);
  const reopened = await action(open);
  const changed = await fetch(ui.url + "/ui/auth/connection", {
    method: "POST", headers: { Origin: ui.url, "X-Capsule-Session": csrfToken, "Content-Type": "application/json" },
    body: JSON.stringify({ serverUrl: api.config.serverUrl }),
  });
  assert.equal(changed.status, 200, await changed.text());
  assert.equal((await fetch(reopened.url)).status, 404);
});
