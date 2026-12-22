import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseArguments } from "../src/commands/arguments.mjs";
import { dispatch } from "../src/commands/dispatch.mjs";
import { printResult } from "../src/commands/output.mjs";
import { missingServer, serverFixture } from "./serverFixture.mjs";

test("批量原件使用真实版本与租约；预演、外部占用和本地输入错误不会写入", { skip: missingServer }, async t => {
  const { directory, cli } = await serverFixture(t);
  const cap = await cli("create", "影片", "--kind", "files");
  const file = join(directory, "files.json");
  const rows = ["assets/首帧.txt", "assets/尾帧.txt"].map(remote => ({ remote, local: "图.txt" }));
  await writeFile(join(directory, "图.txt"), "同一来源");
  const batch = (...args) => cli("put-batch", cap.name, "--file", file, ...args);
  await writeFile(file, JSON.stringify([...rows, rows[0]]));
  await assert.rejects(batch("--token", cap.token), /目标重复/);
  await writeFile(file, JSON.stringify([...rows, { remote: "x", local: "缺少文件" }]));
  await assert.rejects(batch("--token", cap.token), /ENOENT/);
  await writeFile(file, JSON.stringify(rows));
  assert.equal((await batch("--dry-run")).token, cap.token);
  assert.equal((await cli("lease-status", cap.name)).leases.length, 0);
  const id = "eb6b993b-ecb1-40c1-bf98-9faf72487f8e";
  const lease = (await cli("lease-acquire", cap.name, "--id", id, "--scope", "content")).lease;
  await assert.rejects(batch("--token", cap.token), /占用/);
  const result = await batch("--lease", lease.token, "--token", cap.token);
  assert.deepEqual(result.counts, { completed: 2, remaining: 0 });
  assert.ok(result.items.every(row => row.commit && row.eventId));
  assert.equal((await cli("stat", cap.name)).token, result.token);
  assert.equal((await cli("lease-status", cap.name)).leases[0].id, id);
  await cli("lease-release", cap.name, "--id", id, "--lease", lease.token);
  await assert.rejects(batch("--token", cap.token), /版本已变化/);
  await writeFile(join(directory, "图.txt"), "修改");
  const updated = await batch("--token", result.token);
  assert.equal(updated.items.length, 2);
  assert.equal((await cli("lease-status", cap.name)).leases.length, 0);
  assert.equal((await cli("read", cap.name, rows[1].remote)).body, "修改");
});

test("续租期间的未知写入保留最后成功版本及事件，停止随后文件并释放自有占用", async t => {
  const dir = await mkdtemp(join(tmpdir(), "batch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "list.json");
  await writeFile(file, JSON.stringify(["a", "b", "c"].map(remote => ({ local: "list.json", remote }))));
  t.mock.timers.enable({ apis: ["setInterval"] });
  const calls = [];
  const api = { config: {}, path: () => "/cap", async json(_path, method = "GET") {
    calls.push(method);
    return method === "GET" ? { kind: "files", token: "v1" } : { lease: { token: "private" } };
  }, async upload(_name, entry, _file, token) {
    assert.equal(this.leaseProof, "private");
    calls.push([entry, token]);
    if (entry === "a") {
      t.mock.timers.tick(5000);
      return { token: "v2", commit: "first", eventId: "E1" };
    }
    throw Object.assign(new Error("结果未知"), { uncertain: true, eventId: "E2" });
  } };
  const receipt = await dispatch(parseArguments(["put-batch", "剪辑", "--file", file, "--token", "v1"]), api);
  assert.deepEqual(calls, ["GET", "POST", ["a", "v1"], "PATCH", ["b", "v2"], "DELETE"]);
  assert.deepEqual(receipt.counts, { completed: 1, remaining: 2 });
  assert.equal(receipt.token, "v2");
  assert.equal(receipt.exitCode, 1);
  assert.equal(receipt.failedEntry, "b");
  assert.equal(receipt.error.unknownResult, true);
  assert.equal(receipt.error.eventId, "E2");
});

test("原样运行输出可分别解析，超预算不返回残缺 JSON", async () => {
  let stdout = "", stderr = "";
  const io = { stdout: { write: text => { stdout += text; } }, stderr: { write: text => { stderr += text; } } };
  const args = parseArguments(["run", "剪辑", "--raw", "--", "--help"]);
  await printResult({ stdout: '{"n":1}', stderr: "诊断\n" }, args, io);
  assert.deepEqual(JSON.parse(stdout), { n: 1 });
  assert.equal(stderr, "诊断\n");
  await assert.rejects(printResult({ id: "run-id", stdout: "a".repeat(12001), stderr: "" }, args, io), /run-id/);
  assert.equal(stdout, '{"n":1}');
});

test("整批单提交共用事件，后项冲突时恢复前项，不重放", { skip: missingServer }, async t => {
  const { directory, cli } = await serverFixture(t);
  const cap = await cli("create", "目录", "--kind", "files");
  const file = join(directory, "batch.json");
  const plan = (...names) => writeFile(file, JSON.stringify(names.map(remote => ({ local: "source", remote }))));
  const batch = (...args) => cli("put-batch", cap.name, "--file", file, "--atomic", ...args);
  const history = async () => (await cli("history", cap.name, "--limit", "1")).total;
  await writeFile(join(directory, "source"), "初始");
  await plan("index", "parts/value");
  const before = await history();
  const preview = await batch("--dry-run");
  assert.equal(preview.atomic, true);
  const saved = await batch("--token", preview.token);
  assert.equal(saved.items.length, 2);
  assert.equal(saved.items[0].eventId, saved.items[1].eventId);
  assert.equal(saved.items[0].commit, saved.items[1].commit);
  assert.equal(await history(), before + 1);
  await writeFile(join(directory, "source"), "覆盖");
  await plan("index", "parts");
  await assert.rejects(batch("--token", saved.token));
  assert.equal((await cli("stat", cap.name)).token, saved.token);
  assert.equal((await cli("read", cap.name, "index")).body, "初始");
  assert.equal(await history(), before + 1);
  await assert.rejects(batch("--token", preview.token), /版本已变化/);
  await writeFile(join(directory, "source"), Buffer.alloc(800000));
  await assert.rejects(batch("--dry-run"), /1 MiB/);
});
