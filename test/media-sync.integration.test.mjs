import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import test from "node:test";
import { ApiClient } from "../src/api/client.mjs";
import { synchronize } from "../src/cache/sync.mjs";
import { runCapsule } from "../src/runtime/run.mjs";
import { git } from "../src/system/process.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

function cloudFixture() {
  const objects = new Map();
  const mediaStore = {
    primary: true,
    async ensure(key, path) { objects.set(key, await readFile(path)); },
    async stream(key, { start, end }) {
      const bytes = objects.get(key);
      if (bytes) return Readable.from([bytes.subarray(start, end + 1)]);
    },
  };
  return { objects, mediaStore };
}

test("真实客户端与本地云媒体服务端同步附件、数据库、Skill 及单文件，保持原件与提交分离", {
  skip: missingServer, timeout: 60000,
}, async (t) => {
  const { objects, mediaStore } = cloudFixture();
  const { application, clientHome, directory, cli } = await serverFixture(t, { mediaStore });
  const api = new ApiClient({ serverUrl: application.url, home: clientHome, token: "integration-only-token" });
  const cases = [
    ["markdown", "课程.md", "assets/封面.png"], ["files", "产品", "视频/营销.mp4"],
    ["html", "图册", "images/封面.png"],
    ["database", "资料库", "media/图片.jpg"], ["code", "素材工具", "assets/icon.png"],
    ["audio", "培训.mp3"], ["image", "商品图.png"], ["video", "广告.mp4"], ["file", "宣传.mov"],
  ];
  for (const [kind, name, entry] of cases) {
    let cap = await application.capsules.create({ name, kind });
    if (kind === "code") cap = await application.capsules.write(name, { token: cap.token, entry: "scripts/cli.mjs",
      body: "import { readFileSync } from 'node:fs'; console.log(readFileSync('assets/icon.png').toString('hex'));" });
    const bytes = Buffer.from([0, 127, 255, 82]);
    const file = join(directory, "input");
    await writeFile(file, bytes);
    cap = await application.capsules.putFile(name, entry, file, cap.token);
    const result = kind === "markdown" ? await cli("sync", name) : await synchronize(api, name);
    assert.equal(result.commit, cap.commit);
    assert.equal(await git(["status", "--porcelain"], result.repository), "");
    assert.match(await readFile(join(result.repository, entry ?? name), "latin1"), /^\0capsule-media-v1 /u);
    assert.deepEqual(await readFile(join(result.originals, entry ?? name)), bytes);
    if (kind === "code") {
      const run = await runCapsule(api, name);
      assert.equal(run.exitCode, 0);
      assert.equal(run.stdout.trim(), bytes.toString("hex"));
    }
    if (kind === "database") {
      const db = new DatabaseSync(join(result.originals, "data.sqlite"), { readOnly: true });
      try {
        const row = db.prepare("SELECT size,sha256 FROM _cap_files WHERE path=?").get(entry);
        assert.equal(row.size, bytes.length);
        assert.equal(row.sha256, createHash("sha256").update(bytes).digest("hex"));
      } finally { db.close(); }
    }
  }
  assert.equal(objects.size, 1);
});

test("同名内外 Skill 按代码所在库读取自身附件，兼容云引用与随包原件", {
  skip: missingServer, timeout: 60000,
}, async t => {
  const { mediaStore } = cloudFixture();
  const { directory, cli } = await serverFixture(t, { token: "", mediaStore });
  const name = "附件工具", file = join(directory, "input"), entry = "assets/sample.wav";
  const inner = (...args) => cli("--scope", name, ...args);
  const manifest = "---\nname: asset-test\ndescription: 读取代码附件\nmetadata: { capsule-media: lazy-v1 }\n---\n";
  const source = [
    'import { pathToFileURL } from "node:url";',
    'const { readSkillAsset } = await import(pathToFileURL(process.env.CAPSULE_CLIENT_CLI).href);',
    'const bytes = await readSkillAsset(process.cwd(), "assets/sample.wav");',
    'console.log(JSON.stringify([process.env.CAPSULE_SKILL_CODE_SCOPE, bytes.toString()]));',
  ].join("\n");
  for (const [invoke, body] of [[cli, "外部附件"], [inner, "内部附件"]]) {
    let cap = await invoke("create", name, "--kind", "code");
    for (const [path, data] of [["SKILL.md", manifest], ["scripts/cli.mjs", source], [entry, body]]) {
      await writeFile(file, data);
      cap = await invoke("put", name, path, file, "--token", cap.token);
    }
    const synced = await invoke("sync", name);
    assert.equal(synced.originals, undefined);
    const stored = await readFile(join(synced.repository, entry));
    if (invoke === cli || !stored.equals(Buffer.from(body))) assert.match(stored.toString("latin1"), /^\0capsule-media-v1 /u);
  }
  for (const [invoke, body] of [[inner, "内部附件"], [cli, "外部附件"], [inner, "内部附件"]]) {
    const result = await invoke("run", name);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [invoke === cli ? "" : name, body]);
  }
});
