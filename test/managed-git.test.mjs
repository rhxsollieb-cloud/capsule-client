import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git, gitResult } from "../src/system/process.mjs";

test("受管 Git 以指定仓库为准，隔离宿主 Git 配置并固定钩子与属性策略", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "capsule git policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "employee");
  const repository = join(root, "cache");
  const scratch = join(workspace, "staging");
  for (const folder of [workspace, repository]) {
    await mkdir(folder);
    await git(["init", "-b", "main"], folder);
  }
  await mkdir(scratch);
  await git(["config", "core.hooksPath", "employee-hooks"], repository);
  await git(["config", "core.fsmonitor", "true"], repository);

  const globalConfig = join(root, "employee.gitconfig");
  await writeFile(globalConfig, "[capsule]\n    marker = employee\n");
  for (const [key, value] of Object.entries({
    GIT_DIR: join(workspace, ".git"), GIT_WORK_TREE: workspace, GIT_CONFIG_GLOBAL: globalConfig,
  })) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }

  assert.equal(await realpath(await git(["rev-parse", "--show-toplevel"], repository)), await realpath(repository));
  assert.notEqual((await gitResult(["rev-parse", "--git-dir"], scratch, { check: false })).exitCode, 0);
  assert.equal((await gitResult(["config", "--get", "capsule.marker"], repository, { check: false })).exitCode, 1);
  assert.equal(await git(["config", "--local", "--get", "core.hooksPath"], repository), "employee-hooks");
  assert.equal(await git(["config", "--get", "core.hooksPath"], repository), devNull);
  assert.equal(await git(["config", "--get", "core.attributesFile"], repository), devNull);
  assert.equal(await git(["config", "--get", "core.fsmonitor"], repository), "false");
});
