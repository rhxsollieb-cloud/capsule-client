import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clientNotices } from "../src/system/client-notices.mjs";
import { installedClient, updateClient } from "../src/system/client-update.mjs";
import { git } from "../src/system/process.mjs";

const official = "https://github.com/rhxsollieb-cloud/capsule-client.git";
const developer = "codex/team-client";

const autoUpdate = process.env.CAPSULE_AUTO_UPDATE;
test.before(() => { delete process.env.CAPSULE_AUTO_UPDATE; });
test.after(() => {
  if (autoUpdate === undefined) delete process.env.CAPSULE_AUTO_UPDATE;
  else process.env.CAPSULE_AUTO_UPDATE = autoUpdate;
});

// Construct a real fast-forward locally. Only discovery, dependency preparation
// and the running-workbench check are injected. No network or npm runs here.
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "Capsule 更新测试 ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = (...args) => git(args, root);
  const write = (path, data) => writeFile(join(root, path), data);
  const read = path => readFile(join(root, path), "utf8");
  const head = () => run("rev-parse", "HEAD");
  const commit = subject => run("-c", "user.name=Capsule Test", "-c", "user.email=test@example.invalid", "commit", "-m", subject);
  await run("init", "-b", "main");
  await run("remote", "add", "origin", official);
  await mkdir(join(root, ".local"));
  await mkdir(join(root, "src"));
  await write(".gitignore", ".local/\nnode_modules/\n");
  await write(".local/state.txt", "本机资料\n");
  await write("package.json", '{"name":"capsule-client","version":"0.2.0","private":true}\n');
  await write("package-lock.json", '{"lockfileVersion":3}\n');
  await write("src/cli.mjs", "export const value = 1;\n");
  await write("本机 调试.md", "原始说明\n");
  await run("add", ".");
  await commit("base");
  const from = await head();
  await run("update-ref", "refs/remotes/origin/main", from);
  await run("branch", "--set-upstream-to=origin/main", "main");
  await run("switch", "-c", "next");
  await write("src/cli.mjs", "export const value = 2;\n");
  await write("package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
  await run("add", ".");
  await commit("upstream");
  const to = await head();
  await run("switch", "main");
  const prepared = [];
  const update = (options = {}) => updateClient({
    root,
    fetchMain: async () => to,
    prepare: async input => { prepared.push(input); },
    busy: async () => false,
    ...options,
  });
  async function snapshot() {
    return {
      head: await head(),
      branch: await run("branch", "--show-current"),
      status: await run("status", "--porcelain=v1", "-z"),
      index: await run("write-tree"),
      cli: await read("src/cli.mjs"),
      local: await read("本机 调试.md"),
      state: await read(".local/state.txt"),
    };
  }
  return { root, from, to, run, write, read, commit, update, prepared, snapshot };
}

test("客户端只检查时不改工作树，默认快进按提交更新并保留 .local", async t => {
  const { root, from, to, update, prepared, snapshot } = await fixture(t);
  const initial = await snapshot();
  const available = await update({ checkOnly: true });
  assert.equal(available.state, "available");
  assert.equal(available.current, from);
  assert.equal(available.latest, to);
  assert.deepEqual(await snapshot(), initial);
  assert.equal(prepared.length, 0);
  const result = await update();
  assert.equal(result.state, "updated");
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].root, root);
  assert.equal(prepared[0].from, from);
  assert.equal(prepared[0].to, to);
  assert.ok([...prepared[0].changed].includes("package-lock.json"));
  const after = await snapshot();
  assert.equal(after.head, to);
  assert.equal(after.cli, "export const value = 2;\n");
  assert.equal(after.state, initial.state);
  assert.equal(after.status, "");
  const current = await update({ automatic: true });
  assert.equal(current.state, "current");
  assert.equal(current.current, to);
  assert.equal(prepared.length, 1);
});

test("真实更新在含中文和空格的路径检出临时源码并复用依赖", async t => {
  const { root, run, write, commit, read } = await fixture(t);
  await mkdir(join(root, "node_modules"));
  await write("node_modules/marker", "本机依赖");
  await write("package.json", JSON.stringify({ name: "capsule-client", bin: { capsule: "src/cli.mjs" } }));
  await run("add", "package.json");
  await commit("configure CLI");
  await run("switch", "-c", "release");
  await mkdir(join(root, "scripts"));
  await write("scripts/build-web.mjs", 'import { access } from "node:fs/promises"; await access("node_modules/marker");\n');
  await write("src/cli.mjs", 'console.log(JSON.stringify({ name: "capsule" }));\n');
  await run("add", "scripts", "src");
  await commit("release");
  const latest = await run("rev-parse", "HEAD");
  await run("switch", "main");

  const result = await updateClient({ root, fetchMain: async () => latest, busy: async () => false });
  assert.equal(result.state, "updated");
  assert.equal(await run("rev-parse", "HEAD"), latest);
  assert.equal(await read("node_modules/marker"), "本机依赖");
});

test("客户端离线或准备依赖失败时保留原提交、索引、工作树和本机资料", async t => {
  const { update, snapshot } = await fixture(t);
  const before = await snapshot();
  await assert.rejects(update({ fetchMain: async () => { throw new Error("offline"); } }));
  assert.deepEqual(await snapshot(), before);
  await assert.rejects(update({ prepare: async () => { throw new Error("prepare failed"); } }));
  assert.deepEqual(await snapshot(), before);
});

const blocked = [
  ["主分支有未暂存修改", async f => f.write("本机 调试.md", "未保存的草稿\n")],
  ["主分支有暂存修改", async f => {
    await f.write("src/cli.mjs", "export const value = 3;\n");
    await f.run("add", "src/cli.mjs");
  }],
  ["主分支已分叉", async f => {
    await f.write("本机 调试.md", "本机提交\n");
    await f.run("add", "本机 调试.md");
    await f.commit("diverged");
  }],
  ["工作台仍在运行", async () => ({ busy: async () => true })],
  ["开发分支未经授权", async f => { await f.run("switch", "-c", developer); }],
];

for (const [label, setup] of blocked) {
  test("客户端自动更新推迟并保留原状，" + label, async t => {
    const f = await fixture(t);
    const options = await setup(f);
    const before = await f.snapshot();
    const result = await f.update({ automatic: true, ...options });
    assert.equal(result.state, "deferred");
    assert.deepEqual(await f.snapshot(), before);
    assert.equal(f.prepared.length, 0);
  });
}

test("客户端拒绝从未识别的上游自动更新", async t => {
  const f = await fixture(t);
  await f.run("remote", "set-url", "origin", "https://github.com/other/capsule-client.git");
  const before = await f.snapshot();
  const result = await f.update({ automatic: true, fetchMain: async () => assert.fail("不应访问未知来源") });
  assert.equal(result.state, "unsupported");
  assert.deepEqual(await f.snapshot(), before);
  assert.equal(f.prepared.length, 0);
});

for (const overlap of [false, true]) {
  test("已授权开发分支仅在更新与本机改动" + (overlap ? "交叉时推迟" : "不重叠时快进"), async t => {
    const f = await fixture(t);
    await f.run("switch", "-c", developer);
    await f.run("config", "--local", "capsule.autoUpdateBranch", developer);
    const path = overlap ? "src/cli.mjs" : "本机 调试.md";
    await f.write(path, "本机未提交修改\n");
    const before = await f.snapshot();
    const result = await f.update({ automatic: true });
    const after = await f.snapshot();
    assert.equal(result.state, overlap ? "deferred" : "updated");
    assert.equal(after.branch, developer);
    assert.equal(after.status, before.status);
    assert.equal(after.head, overlap ? f.from : f.to);
    assert.equal(await f.read(path), "本机未提交修改\n");
    assert.equal(after.state, before.state);
    if (overlap) assert.deepEqual(after, before);
    else assert.equal(after.cli, "export const value = 2;\n");
  });
}

test("准备期间出现新的工作树编辑时，保留草稿并放弃切换", async t => {
  const f = await fixture(t);
  const result = await f.update({
    prepare: async () => { await f.write("src/cli.mjs", "新编辑\n"); },
  });
  assert.equal(result.state, "deferred");
  const after = await f.snapshot();
  assert.equal(after.head, f.from);
  assert.equal(after.cli, "新编辑\n");
  assert.equal(after.state, "本机资料\n");
});

test("准备期间启动工作台时，不替换现有依赖", async t => {
  const f = await fixture(t);
  await mkdir(join(f.root, "node_modules"));
  await f.write("node_modules/marker", "原有依赖");
  let running = false;
  const result = await f.update({
    busy: async () => running,
    prepare: async ({ stage }) => {
      const modules = join(stage, "new-modules");
      await mkdir(modules);
      await writeFile(join(modules, "marker"), "新依赖");
      running = true;
      return modules;
    },
  });
  assert.equal(result.state, "deferred");
  assert.equal((await f.snapshot()).head, f.from);
  assert.equal(await f.read("node_modules/marker"), "原有依赖");
});

test("非 Git 安装不取远程提交，禁用自动更新也不探测网络", async t => {
  const f = await fixture(t);
  const fetchMain = async () => assert.fail("不应访问上游");
  const unsupported = await f.update({ root: join(f.root, "src"), fetchMain });
  assert.equal(unsupported.state, "unsupported");
  const before = process.env.CAPSULE_AUTO_UPDATE;
  try {
    process.env.CAPSULE_AUTO_UPDATE = "0";
    assert.equal((await f.update({ automatic: true, fetchMain })).state, "disabled");
  } finally {
    if (before === undefined) delete process.env.CAPSULE_AUTO_UPDATE;
    else process.env.CAPSULE_AUTO_UPDATE = before;
  }
});

test("依赖已准备但 Git 索引被占用时，快进失败会恢复原依赖", async t => {
  const f = await fixture(t);
  await mkdir(join(f.root, "node_modules"));
  await f.write("node_modules/marker", "原有依赖");
  const before = await f.snapshot();
  const lock = join(f.root, ".git", "index.lock");
  const prepare = async ({ stage }) => {
    const modules = join(stage, "new-modules");
    await mkdir(modules);
    await writeFile(join(modules, "marker"), "新依赖");
    await writeFile(lock, "另一项操作", { flag: "wx" });
    return modules;
  };
  await assert.rejects(f.update({ prepare }));
  assert.equal(await readFile(lock, "utf8"), "另一项操作");
  await rm(lock);
  assert.deepEqual(await f.snapshot(), before);
  assert.equal(await f.read("node_modules/marker"), "原有依赖");
});


test("升级后共享通知仍在缓存旧提交时，不提示倒退或拉取其他来源", async t => {
  const { root, from, to, update } = await fixture(t);
  await update();
  const read = clientNotices({ installed: () => installedClient(root), automatic: true });
  const status = latest => read({ json: async () => ({ latest }) });
  assert.equal((await status(from)).state, "ahead");
  assert.equal((await status(to)).state, "current");
  assert.equal((await status("e".repeat(40))).state, "available");
});
