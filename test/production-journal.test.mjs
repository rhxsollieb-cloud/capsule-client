import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { runCapsule } from "../src/runtime/run.mjs";
import { productionReceiptPath, replayProductionReceipt } from "../src/runtime/productionJournal.mjs";
import { repositoryFixture } from "./fixture.mjs";

const journalCap = "生成日志";
const receipt = {
  version: 1, id: randomUUID(), episode: "短片", tool: "video", action: "prepare",
  startedAt: "2026-12-03T09:00:00Z", finishedAt: "2026-12-03T09:00:01Z", exitCode: 3,
  details: { inputs: [{ name: "图片.png", sha256: "a".repeat(64) }], output: ["片.mp4"], usage: { billedMilliseconds: 1000 } },
};
const code = `import { writeFileSync } from 'node:fs';
writeFileSync(process.env.CAPSULE_PRODUCTION_RECEIPT, ${JSON.stringify(JSON.stringify(receipt))});
console.log("ran once");
process.exitCode = 3;
`;

test("生产回执可从失败的原运行恢复，重复回放保留唯一业务事件，差异或签名 URL 被拒绝", async (t) => {
  const { api } = await repositoryFixture(t, code);
  const original = api.json;
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  let fail = true;
  let conflicts = 1;
  api.json = async (path, method, body) => {
    if (path.name !== journalCap) return original(path, method, body);
    if (path.operation !== "write") return { token: "t", kind: "database" };
    assert.equal(body.token, "t");
    if (fail) throw Object.assign(Error("发布待核对"), { eventId: "event" });
    if (conflicts-- > 0) throw Object.assign(Error("版本有变化"), { code: "VERSION_CONFLICT" });
    for (const { sql: statement, parameters = [] } of body.statements) sql.prepare(statement).run(...parameters);
    return { commit: "journal-version" };
  };
  const result = await runCapsule(api, "工具", [], { journalCap });
  assert.equal(result.exitCode, 3);
  assert.equal(result.journal.eventId, "event");
  assert.match(result.logError.journal, /待核对/);
  assert.equal(result.stdout.trim(), "ran once");

  fail = false;
  for (let i = 0; i < 2; i++) {
    assert.equal((await replayProductionReceipt(api, result.id, journalCap)).id, receipt.id);
  }
  const rows = sql.prepare("SELECT * FROM production_events").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].skill, "工具");
  assert.equal(rows[0].exit_code, 3);
  assert.deepEqual(JSON.parse(rows[0].details_json), receipt.details);

  const path = productionReceiptPath(result.directory);
  const other = JSON.parse(await readFile(path, "utf8"));
  other.action = "changed";
  await writeFile(path, JSON.stringify(other));
  await assert.rejects(replayProductionReceipt(api, result.id, journalCap), /constraint/i);
  assert.equal(sql.prepare("SELECT action FROM production_events").get().action, receipt.action);
  other.details.output = "https://example.test?X-Amz-Signature=demo";
  await writeFile(path, JSON.stringify(other));
  await assert.rejects(replayProductionReceipt(api, result.id, journalCap), /字段无效/);
});

test("选择日志库后只读 Skill 可以不生成回执", async (t) => {
  const { api } = await repositoryFixture(t, "console.log('help');");
  const result = await runCapsule(api, "工具", [], { journalCap });
  assert.equal(result.exitCode, 0);
  assert.equal(result.journal, undefined);
  assert.equal(result.logError, undefined);
});
