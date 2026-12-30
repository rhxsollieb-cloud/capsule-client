import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { parseArguments } from "../src/commands/arguments.mjs";
import { locateSkill } from "../src/commands/locate.mjs";
import { SkillCapsules } from "../web/skill-capsules.mjs";
import { copiedPath, parseSkillLocation } from "../web/skill-location.mjs";
import { TreeFilter } from "../web/tree-toolbar.mjs";

const id = "deadbeef-aaaa-4000-8000-123456789012";
const image = "KB03-G14@" + "f".repeat(24);
const gallery = "品牌图文采集与对比";
const path = gallery + "::/" + image;

test("侧栏按钮和菜单只复制全局名称和受限标识，不回落到隐私路径", () => {
  for (const [skillName, locationKey] of [
    ["Print Seed", id], ["Print Seed", id + "~" + id + "@1234567890abcdef"],
    ["品牌图文创作台", id], ["品牌图文创作台", id + "~" + id + "@1234567890abcdef"],
    [gallery, "link-fe0123456789abcd"],
    [gallery, image], [gallery, image.replace("-G14", "-S01")], [gallery, "shop-1234567890abcdef"], [gallery, image.replace("-G14", "")],
  ]) {
    const copied = [];
    const item = { path: "/商家/私密", name: "标题", locationKey };
    const commands = SkillCapsules.prototype.commands.call({ skillName, onCopyPath: (s) => copied.push(s) }, item);
    assert.equal(commands.copyInList, true);
    commands.copyPath();
    commands.menu.find((x) => x.label === "复制路径").action();
    assert.deepEqual(copied, Array(2).fill(skillName + "::/" + locationKey));
    assert.deepEqual(parseSkillLocation(copied[0]), { name: skillName, key: locationKey });
  }
  assert.throws(() => copiedPath(gallery, { path: "/123" }));
  for (const key of ["link-", "link-123456", "link-fe0123456789abcd/images", "link-fe0123456789abcd@123"]) {
    assert.throws(() => parseSkillLocation(gallery + "::/" + key));
  }
  assert.equal(copiedPath("普通工具", { path: "/abc" }), "/abc");
});

test("外层路径只交给白名单 Skill，独立传入目标文件，不返回内部字段", async () => {
  const { positional, values } = parseArguments(["locate", path, "--original", "new file.gif"]);
  const result = await locateSkill({}, positional[0], values.original, async (_, name, args) => {
    assert.equal(name, gallery);
    assert.deepEqual(args, ["locate", image, "--out", resolve("new file.gif")]);
    return { exitCode: 0, stdout: JSON.stringify({ kind: "image", key: image, hasOriginal: true,
      bytes: 35, sha256: "a".repeat(64), token: "private", url: "private", name: "private" }) };
  });
  assert.deepEqual(result, { skill: gallery, key: image, kind: "image", hasOriginal: true,
    bytes: 35, sha256: "a".repeat(64) });
  for (const text of ["恶意::/" + id, path + "/../other", gallery + "::/KB03-G14", path + "\n--out x"]) {
    await assert.rejects(locateSkill({}, text, undefined, () => assert.fail()), /无法识别/);
  }
});

test("粘贴内部路径不会提交普通搜索，回车定位，中文输入法确认不触发", async () => {
  const input = new EventTarget();
  const calls = [];
  new TreeFilter(input, { query: "", setFilter: (x) => calls.push(x) }, (x) => calls.push(x));
  input.value = path;
  input.dispatchEvent(new Event("input"));
  const enter = (isComposing) => input.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter", isComposing }));
  enter(true);
  assert.deepEqual(calls, []);
  enter(false);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls, [path]);
  assert.equal(input.value, "");
  input.value = "普通查询";
  input.dispatchEvent(new Event("input"));
  assert.deepEqual(calls, [path, "普通查询"]);
});

test("定位店铺时页面清除旧商品选中态，仍能选中店铺", async () => {
  const target = { id: "shop-1", name: "店铺", kind: "shop", path: "/1", selectable: false };
  const sidebar = Object.assign(Object.create(SkillCapsules.prototype), {
    methods: ["locate"], selectionRevision: 1, activeItem: { id: "product" },
    tree: { selected: { id: "product" }, setFilter() {}, isTreeView: () => true, revealSelected() {},
      element: { querySelector: () => null } },
    bridge: { request: async () => {
      sidebar.setActive(null);
      return { item: target };
    } },
    selectItem(item) { this.tree.selected = item; },
  });
  await sidebar.locate("shop-1234567890abcdef");
  assert.equal(sidebar.tree.selected, target);
  assert.equal(sidebar.folderSelected, true);
});

test("产品出图表路径仅回传当前坐标，拒绝伪造路径和单原件下载", async () => {
  const skill = "品牌图文任务分配表";
  const key = "任务分配表/R10C5-成品图片@main.10.5";
  const path = skill + "::/" + key;
  const cell = { key, kind: "cell", sheet: "新表名", row: 9, column: 4, columnName: "定稿图" };
  const found = await locateSkill({}, path, undefined, async (_, name, args) => {
    assert.equal(name, skill);
    assert.deepEqual(args, ["locate", key]);
    return { exitCode: 0, stdout: JSON.stringify({ ...cell, text: "草稿", token: "私有" }) };
  });
  assert.deepEqual(found, { skill, hasOriginal: false, ...cell });
  assert.equal(parseSkillLocation(path.replace("main", id)).name, skill);
  for (const invalid of [path.replace("R10", "R0"), path.replace("main", "../main"), path + "\n--out", path + ".1"])
    assert.throws(() => parseSkillLocation(invalid));
  await assert.rejects(locateSkill({}, path, "file", () => assert.fail()), /单元格/);
  await assert.rejects(locateSkill({}, path, undefined, async () => ({
    exitCode: 0, stdout: JSON.stringify({ ...cell, row: 0 }),
  })), /回执/);
});
