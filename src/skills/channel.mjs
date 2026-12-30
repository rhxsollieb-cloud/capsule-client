import { revalidatedContent } from "../cache/content.mjs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { assertWindowsEntries } from "../system/windowsPaths.mjs";
import { planImport } from "../import/batch-sources.mjs";
import { importBatch } from "../operations/import-batch.mjs";
import { mountCapsule, virtualPath } from "../operations/mounts.mjs";
import { runTransfer, transferHooks } from "../../web/transfer-hooks.mjs";
import { typedRecord } from "./extensions.mjs";
import { directoryImportKinds } from "../../web/capsule-kinds.mjs";

async function entries(api, source) {
  const rows = [];
  let offset = 0;
  do {
    const page = await api.json(api.path(source.name, "entries", { limit: 100, offset }));
    for (const item of page.items) {
      if (!Number.isSafeInteger(item.size) || item.size < 0) throw new Error("无效的原件大小");
      rows.push({ path: entryPath(item.path), size: item.size });
    }
    if (page.nextOffset !== null && !(page.nextOffset > offset)) throw new Error("原件分页无效");
    if (rows.length > 10000) throw new Error("单次传输最多 10000 个条目");
    offset = page.nextOffset;
  } while (offset !== null);
  if (!rows.length) throw new Error("没有可传输的原件");
  assertWindowsEntries(rows.map(row => row.path));
  return rows;
}

async function newTarget(api, name) {
  try { await api.json(api.path(name)); }
  catch (e) { if (e.status === 404) return; throw e; }
  throw new Error("目标名称已存在，请指定另一个副本名称");
}

async function materialize(api, source, files, directory) {
  for (const file of files) {
    const target = join(directory, file.path);
    await mkdir(dirname(target), { recursive: true });
    const path = api.path(source.name, "content", { entry: file.path });
    const downloaded = await api.download(path, target, { openResponse: async () => {
      const { response } = await revalidatedContent(api, source.name, file.path, { allowStreaming: true, expectedToken: source.token });
      if (response.headers.get("X-Capsule-Commit") !== source.commit) {
        await response.body?.cancel();
        throw new Error("传输期间来源发生变化");
      }
      return response;
    } });
    if (downloaded.size !== file.size) throw new Error("原件长度与清单不一致");
  }
}

export async function channel(api, registry, input, hooks = []) {
  const { direction, token, dryRun, path } = input;
  if (!["import", "export"].includes(direction)) throw new Error("通道方向需要 import 或 export");
  const [from, to] = direction === "import" ? [api.outer, api] : [api, api.outer];
  const name = capsuleName(input.name), target = capsuleName(input.target ?? input.name);
  const original = await from.json(from.path(name));
  if ((!dryRun || token) && (!token || token !== original.token))
    throw new Error("请提交预演返回的来源 token，核对最新内容");
  const source = from === api ? await typedRecord(api, original, registry.types) : original;
  const files = await entries(from, original);
  const bytes = files.reduce((total, file) => total + file.size, 0);
  const context = { direction, target, source: Object.freeze({ name, kind: source.kind,
    commit: original.commit, token: original.token }), description: original.description || "", bytes };
  const checkSource = async () => {
    const current = await from.json(from.path(name));
    if (current.token !== original.token || current.commit !== original.commit) throw new Error("传输期间来源发生变化");
  };
  if (path) {
    const mount = virtualPath(path, { root: false });
    if (mount.split("/").at(-1) !== target) throw new Error("挂载末段必须等于副本名称");
    await to.json(to.query("/api/mounts", { path: mount.slice(0, mount.lastIndexOf("/")) || "/", limit: 1 }));
  }
  const result = await runTransfer(context, [...transferHooks(registry.channels[direction]), ...hooks], async value => {
    if (typeof value.description !== "string" || value.description.length > 180) throw new Error("目标简述最多 180 字符");
    await newTarget(to, target);
    await checkSource();
    const preview = { direction, source: value.source, target, bytes, entries: files.length,
      description: value.description, token: original.token, dryRun: !!dryRun };
    if (dryRun) return preview;
    const base = join(api.config.home, "transfers");
    await mkdir(base, { recursive: true });
    const temp = await mkdtemp(join(base, "copy-"));
    try {
      await materialize(from, original, files, temp);
      await checkSource();
      const kind = original.kind;
      const data = directoryImportKinds.includes(kind) ? { directory: temp }
        : { file: join(temp, kind === "database" ? "data.sqlite" : files[0].path) };
      const plan = await planImport([{ ...data, name: target, kind, description: value.description }], temp, { verify: true });
      const receipt = await importBatch(to, plan, { verify: true });
      if (receipt.exitCode) throw Object.assign(new Error(receipt.error.message), { result: receipt });
      let saved = receipt.items[0];
      try {
        if (kind === "database") for (const file of files) {
          if (file.path === "data.sqlite") continue;
          saved = await to.upload(target, file.path, join(temp, file.path), saved.token);
        }
        if (path) await mountCapsule(to, { name: target, path });
      } catch (error) {
        error.result = { target, commit: saved.commit, eventId: saved.eventId, incomplete: true };
        error.message += "。目标已创建，请核对已完成的条目，勿重复导入";
        throw error;
      }
      return { ...preview, kind, path, commit: saved.commit, token: saved.token, eventId: saved.eventId };
    } finally { await rm(temp, { recursive: true, force: true }); }
  });
  return context.receipt ? { ...result, receipt: context.receipt } : result;
}
