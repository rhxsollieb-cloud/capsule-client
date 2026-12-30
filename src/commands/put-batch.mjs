import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { seedUploads } from "../cache/content-seed.mjs";
import { leasedApi, leaseOperation } from "../operations/leases.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { assertWindowsEntries } from "../system/windowsPaths.mjs";
import { readJsonInput } from "./input.mjs";
import { machineError } from "./output.mjs";
import { directoryKinds } from "../../web/capsule-kinds.mjs";

async function readEntries(file, context) {
  const rows = await readJsonInput(file, context);
  if (!Array.isArray(rows) || !rows.length || rows.length > 1000)
    throw new Error("清单需要 1–1000 个 {local, remote} 文件项");
  const root = file === "-" ? process.cwd() : dirname(resolve(file));
  const targets = new Set();
  const entries = [];
  for (const row of rows) {
    if (typeof row?.local !== "string" || !row.local || typeof row.remote !== "string" ||
        Object.keys(row).some(key => !["local", "remote"].includes(key))) throw new Error("清单项需要 local 和 remote");
    const remote = entryPath(row.remote).normalize("NFC");
    if (remote.length > 1024 || remote.split("/").some(part => part.toLowerCase() === ".git"))
      throw new Error("无效的内部路径：" + remote);
    if (targets.has(remote)) throw new Error("清单中目标重复：" + remote);
    const local = resolve(root, row.local);
    const info = await stat(local);
    if (!info.isFile()) throw new Error("需要普通文件：" + local);
    await access(local, constants.R_OK);
    entries.push({ local, remote, size: info.size, mtimeMs: info.mtimeMs });
    targets.add(remote);
  }
  assertWindowsEntries(targets);
  return entries;
}

// The caller supplies the local manifest on both runs. A preview can never
// redirect an upload to an arbitrary local file.
function previewBatch(name, token, atomic, entries) {
  const reviewDigest = createHash("sha256").update(JSON.stringify({ name, token, atomic, entries })).digest("hex");
  return { name, token, atomic, reviewDigest, dryRun: true, total: entries.length,
    items: entries.map(({ remote, size }) => ({ path: remote, size })) };
}

function reviewedMode(plan, name, entries) {
  if (plan?.dryRun !== true || plan.name !== name || typeof plan.token !== "string" || !plan.token ||
      typeof plan.atomic !== "boolean" || plan.total !== entries.length || !Array.isArray(plan.items) ||
      plan.items.length !== entries.length || plan.truncated || plan.dataOmitted)
    throw new Error("需要同一胶囊的完整 put-batch 预演文件，请用 --dry-run --out 重新预演");
  const expected = previewBatch(name, plan.token, plan.atomic, entries);
  if (expected.reviewDigest !== plan.reviewDigest || expected.items.some(({ path, size }, index) =>
    path !== plan.items[index]?.path || size !== plan.items[index]?.size))
    throw new Error("预演、清单或本地文件已变化，请重新预演");
  return { token: plan.token, atomic: plan.atomic };
}

function validateTarget(state, entries) {
  if (!directoryKinds.has(state.kind)) throw new Error("批量写入需要目录型 cap");
  for (const { remote } of entries) {
    if (state.kind === "markdown" && remote !== "README.md" && !remote.startsWith("assets/"))
      throw new Error("Markdown cap 仅接受 README.md 与 assets/ 下的文件：" + remote);
    if (state.kind === "database" && !["说明.md", "data.sqlite"].includes(remote) && !remote.startsWith("media/"))
      throw new Error("数据库 cap 仅接受说明.md、data.sqlite 与 media/ 下的文件：" + remote);
  }
}

export function atomicBatchFits(state, entries) {
  if (!Number.isSafeInteger(state.batchWriteBytes) || !entries.length || entries.length > 1000) return false;
  const envelope = { token: state.token, entries: entries.map(({ remote }) => ({ entry: remote, base64: "" })) };
  const bytes = entries.reduce((n, row) => n + 4 * Math.ceil(row.size / 3), Buffer.byteLength(JSON.stringify(envelope)));
  return bytes <= Math.min(state.batchWriteBytes, 1024 * 1024);
}

async function atomicWrite(writer, state, name, entries) {
  const payload = [];
  for (const { remote, local, size } of entries) {
    const bytes = await readFile(local);
    if (bytes.length !== size) throw new Error("清单文件大小已变化，请重新预演");
    payload.push({ entry: remote, base64: bytes.toString("base64") });
  }
  const receipt = await writer.json(writer.path(name, "write"), "POST", { token: state.token, entries: payload });
  if (!receipt?.token || !receipt.commit || receipt.written !== entries.length)
    throw Object.assign(new Error("批量提交回执不完整，请核对版本和事件"), { uncertain: true, eventId: receipt?.eventId });
  await seedUploads(writer, name, receipt, payload.map(item => ({
    path: item.entry, bytes: Buffer.from(item.base64, "base64"),
  })));
  return receipt;
}

export async function putBatchCommand(api, { positional, values }, context) {
  const name = capsuleName(positional[0]);
  const entries = await readEntries(values.file, context);
  if (values.plan !== undefined)
    values = reviewedMode(await readJsonInput(values.plan, context), name, entries);
  const state = await api.json(api.path(name));
  validateTarget(state, entries);
  if (values.token !== undefined && values.token !== state.token)
    throw Object.assign(new Error("cap 版本已变化，请核对当前内容和清单"), { code: "VERSION_CONFLICT", status: 409 });
  const mode = values.atomic ? { atomic: true } : {};
  if (values.atomic && !atomicBatchFits(state, entries))
    throw new Error("服务端或胶囊不支持单次提交，或清单超出 1 MiB 请求上限");
  if (values["dry-run"]) return previewBatch(name, state.token, Boolean(values.atomic), entries);

  const id = randomUUID();
  const own = !api.leaseProof;
  const lease = own ? (await leaseOperation(api, "lease-acquire", { name, id, scope: "content" })).lease.token : api.leaseProof;
  const writer = leasedApi(api, lease);
  const credentials = { name, id, lease };
  const diagnose = error => machineError(error, { token: api.config?.token, leaseToken: lease }).error;
  const items = [], cacheWarnings = [];
  let token = values.token, renewing, renewError, failure, releaseError;
  const timer = own && setInterval(() => {
    if (!renewing && !renewError)
      renewing = leaseOperation(api, "lease-renew", credentials).catch(error => { renewError = error; })
        .finally(() => { renewing = undefined; });
  }, 5000);
  try {
    if (values.atomic) {
      const result = await atomicWrite(writer, state, name, entries);
      token = result.token;
      if (result.cacheWarnings) cacheWarnings.push(...result.cacheWarnings);
      for (const row of entries) items.push({ path: row.remote, commit: result.commit, eventId: result.eventId });
    } else for (const row of entries) {
      if (renewError) throw renewError;
      const receipt = await writer.upload(name, row.remote, row.local, token);
      if (!receipt?.token || !receipt.commit)
        throw Object.assign(new Error("上传已返回但缺少版本回执，请核对该文件"), { uncertain: true, eventId: receipt?.eventId });
      token = receipt.token;
      if (receipt.cacheWarnings) cacheWarnings.push(...receipt.cacheWarnings);
      items.push({ path: row.remote, commit: receipt.commit, eventId: receipt.eventId });
    }
  } catch (error) {
    failure = diagnose(error);
  } finally {
    if (own) {
      clearInterval(timer);
      await renewing;
      try { await leaseOperation(api, "lease-release", credentials); }
      catch (error) { releaseError = diagnose(error); }
    }
  }
  return { ...mode, name, token, total: entries.length, items,
    ...(cacheWarnings.length ? { cacheWarnings } : {}),
    counts: { completed: items.length, remaining: entries.length - items.length },
    ...(failure ? { failedEntry: values.atomic ? undefined : entries[items.length].remote, error: failure } : {}),
    ...(releaseError ? { releaseError } : {}), exitCode: failure || releaseError ? 1 : 0 };
}
