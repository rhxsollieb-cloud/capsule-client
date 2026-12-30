import assert from "node:assert/strict";
import test from "node:test";
import { syncLabel } from "../web/work-sync.mjs";
import { prepare } from "../src/work/changes.mjs";

test("顶部状态优先展示冲突、未知与失败，待同步不会被标为已确认", () => {
  const label = counts => syncLabel({ counts, total: Object.values(counts).reduce((a,b) => a + b, 0) });
  assert.equal(label({}), "无待同步项");
  assert.equal(label({ queued: 3 }), "本地已保存 · 待同步 3");
  assert.equal(label({ queued: 2, sending: 1 }), "正在同步 · 3");
  assert.equal(label({ checking: 1, conflict: 1, failed: 2, uncertain: 1 }), "同步待处理 · 4");
});

test("拒绝将附件组、删除、带依赖的替换声明为可合并移动", () => {
  const row = { name: "画布", kind: "files", space: "local" };
  const part = { entry: "layer.json", text: "{}" };
  const make = (changes, after) => prepare(row, { revision: "v1", changes, mergeKey: "layer", after });
  assert.throws(() => make([part, { entry: "a.png", bytes: Buffer.from([1]) }]), { code: "WORK_INPUT" });
  assert.throws(() => make([{ entry: "layer.json", delete: true }]), { code: "WORK_INPUT" });
  assert.throws(() => make([part], ["prior"]), { code: "WORK_INPUT" });
  assert.equal(make([part]).parts[0].entry, part.entry);
});
