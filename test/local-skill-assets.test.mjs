import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSkillAsset } from "../src/cli.mjs";

test("本机 SDK 普通附件不联网，云引用按运行身份取件并检查提交与两种摘要", async t => {
  const root = await mkdtemp(join(tmpdir(), "capsule-asset-"));
  const name = "音频测试", entry = "sample.wav", file = join(root, entry);
  const commit = "a".repeat(40), bytes = Buffer.from("RIFF test data");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const oid = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
  const pointer = Buffer.from("\0capsule-media-v1 " + sha + " " + oid + " " + bytes.length + "\n");
  const env = { CAPSULE_SERVER_URL: "https://local-skill.invalid", CAPSULE_CLIENT_HOME: root,
    CAPSULE_CONFIG_HOME: root, CAPSULE_TOKEN: "test-account", CAPSULE_SKILL_NAME: name, CAPSULE_SKILL_COMMIT: commit,
    CAPSULE_SKILL_SCOPE: name, CAPSULE_SCOPE_INCARNATION: randomUUID(), CAPSULE_SKILL_CODE_SCOPE: "" };
  const original = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  let calls = 0, transfers = 0, denied = false, latest = commit, scopedCode = false;
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    calls++;
    const prefix = scopedCode ? "/api/scopes/" + encodeURIComponent(name) : "/api";
    assert.equal(url, env.CAPSULE_SERVER_URL + prefix + "/capsules/" + encodeURIComponent(name) + "/content?entry=" + entry);
    assert.equal(headers.get("X-Capsule-Scope-Incarnation"), scopedCode ? env.CAPSULE_SCOPE_INCARNATION : null);
    assert.equal(headers.get("Authorization"), "Bearer test-account");
    if (denied) return Response.json({ error: "撤销权限" }, { status: 403 });
    const etag = '"' + oid + '"';
    const meta = { ETag: etag, "X-Capsule-Commit": latest };
    if (scopedCode) meta["X-Capsule-Scope-Incarnation"] = env.CAPSULE_SCOPE_INCARNATION;
    if (headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: meta });
    transfers++;
    return new Response(bytes, { headers: { ...meta, "Content-Length": String(bytes.length) } });
  });
  await writeFile(file, bytes);
  assert.deepEqual(await readSkillAsset(root, entry), bytes);
  await assert.rejects(readSkillAsset(root, "../some.wav"));
  await writeFile(file, "\0capsule-media-v1 invalid\n");
  await assert.rejects(readSkillAsset(root, entry), { code: "MEDIA_REFERENCE" });
  assert.equal(calls, 0);
  await writeFile(file, pointer);
  assert.deepEqual(await readSkillAsset(root, entry), bytes);
  assert.deepEqual(await readSkillAsset(root, entry), bytes);
  assert.equal(calls, 2);
  assert.deepEqual(await readFile(file), pointer);
  for (const id of [sha, oid]) {
    await writeFile(file, pointer.toString().replace(id, "0".repeat(id.length)));
    await assert.rejects(readSkillAsset(root, entry), { code: "MEDIA_REFERENCE" });
  }
  await writeFile(file, pointer);
  latest = "b".repeat(40);
  await assert.rejects(readSkillAsset(root, entry), { code: "CONTENT_VERSION_CHANGED" });
  denied = true;
  await assert.rejects(readSkillAsset(root, entry), { status: 403 });
  assert.equal(transfers, 1);

  // Host extension code reads its outer bundle. Even a same-named internal
  // Skill must send the pinned host incarnation and maintain a separate cache.
  denied = false;
  latest = commit;
  scopedCode = true;
  process.env.CAPSULE_SKILL_CODE_SCOPE = name;
  assert.deepEqual(await readSkillAsset(root, entry), bytes);
  assert.deepEqual(await readSkillAsset(root, entry), bytes);
  assert.equal(transfers, 2);
  const before = calls;
  process.env.CAPSULE_SKILL_SCOPE = "另一个宿主";
  await assert.rejects(readSkillAsset(root, entry), /宿主身份/u);
  process.env.CAPSULE_SKILL_SCOPE = name;
  delete process.env.CAPSULE_SCOPE_INCARNATION;
  await assert.rejects(readSkillAsset(root, entry), /宿主身份/u);
  assert.equal(calls, before);
});
