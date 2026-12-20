import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { supportsScope } from "../commands/scope.mjs";
import { commands, kinds } from "../commands/catalog.mjs";
import { readTextInput } from "../commands/input.mjs";
import { importDirectory } from "../operations/import.mjs";
import { capsuleName } from "../system/paths.mjs";

const inherited = Object.freeze(Object.values(commands).filter(supportsScope).map(command => command.name));
export const declaration = "capsule.extensions.json";
const marker = "assets/capsule.type.json";
const keys = (value, fields) => {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    fields && Object.keys(value).some(key => !fields.includes(key))) throw new Error("Skill 扩展声明含未知字段或格式不正确");
};
const label = name => {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(name) || Object.hasOwn(Object.prototype, name))
    throw new Error("扩展标识需为小写字母开头的单词，可含数字与连字符");
};

export function registry(native, input = { version: 1 }) {
  keys(input, ["version", "types", "commands", "channels"]);
  if (input.version !== 1) throw new Error("不支持的 Skill 扩展版本");
  const { types = {}, commands: aliases = {}, channels = {} } = input;
  keys(types); keys(aliases); keys(channels, ["import", "export"]);
  for (const [name, spec] of Object.entries(types)) {
    label(name);
    keys(spec, ["base", "body", "description"]);
    if (native.includes(name) || !["files", "markdown"].includes(spec.base) || !native.includes(spec.base) ||
      typeof (spec.body ?? "") !== "string" || typeof (spec.description ?? "") !== "string")
      throw new Error("扩展类型需继承 files 或 markdown，且不能覆盖内置类别");
  }
  for (const [name, spec] of Object.entries(aliases)) {
    label(name);
    keys(spec, ["command", "kind", "skill", "description"]);
    if (Object.hasOwn(commands, name) || ["help", "channel", "extensions"].includes(name))
      throw new Error("扩展不能覆盖已有命令 " + name);
    if (spec.skill !== undefined) {
      label(spec.skill);
      if (spec.command || spec.kind) throw new Error("业务命令与基础命令别名不能同时指定");
    } else if (!Object.hasOwn(commands, spec.command) || (spec.kind &&
      (!["create", "list"].includes(spec.command) || !(native.includes(spec.kind) || Object.hasOwn(types, spec.kind)))))
      throw new Error("扩展命令未绑定可用的基础操作或类型");
  }
  for (const chain of Object.values(channels)) {
    if (!Array.isArray(chain) || chain.length > 32) throw new Error("通道需提供有序钩子数组");
    for (const hook of chain) {
      if (hook?.use === "allow-kinds") {
        keys(hook, ["use", "kinds"]);
        if (!Array.isArray(hook.kinds) || !hook.kinds.every(value => native.includes(value) || Object.hasOwn(types, value)))
          throw new Error("通道包含未知类型");
      } else if (hook?.use === "limit-bytes") {
        keys(hook, ["use", "bytes"]);
        if (!Number.isSafeInteger(hook.bytes) || hook.bytes < 1) throw new Error("通道大小限制无效");
      } else if (hook?.use === "prefix-description") {
        keys(hook, ["use", "prefix"]);
        if (typeof hook.prefix !== "string") throw new Error("通道前缀无效");
      } else if (hook?.use === "require-description" || hook?.use === "receipt") keys(hook, ["use"]);
      else throw new Error("未注册的通道钩子");
    }
  }
  return { native, inherited, types, commands: aliases, channels };
}

async function optionalJSON(api, name, entry, commit) {
  let response;
  try { response = await api.response(api.path(name, "content", { entry })); }
  catch (error) { if (error.status === 404) return undefined; throw error; }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65536) throw new Error(entry + " 超过 64 KiB");
    chunks.push(chunk);
  }
  if (commit && response.headers.get("X-Capsule-Commit") !== commit)
    throw new Error("读取期间版本发生变化，请重新查看");
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function skillRegistry(api) {
  const input = await optionalJSON(api.outer, api.scope.name, declaration, api.scope.commit);
  return registry(api.scope.kinds, input);
}

// Drag operations must obey the rules of the version actually running.
export async function registeredChannels(snapshot) {
  const path = join(snapshot, declaration);
  const info = await lstat(path).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (!info) return;
  if (!info.isFile() || info.size > 65536) throw new Error(declaration + " 需要为不超过 64 KiB 的普通文件");
  return registry(kinds, JSON.parse(await readFile(path, "utf8"))).channels;
}

export async function typedRecord(api, record, types) {
  if (!Object.values(types).some(spec => spec.base === record.kind)) return record;
  const type = await optionalJSON(api, record.name, marker, record.commit);
  if (type?.version !== 1 || !Object.hasOwn(types, type.kind) || types[type.kind].base !== record.kind) return record;
  return { ...record, storageKind: record.kind, kind: type.kind };
}

async function createTyped(api, args, context, spec) {
  const { kind, description, body } = args.values;
  const name = capsuleName(args.positional[0]);
  const content = body !== undefined ? await readTextInput(body, context) : spec.body ?? "";
  const root = join(api.config.home, "imports");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "typed-"));
  try {
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, marker), JSON.stringify({ version: 1, kind }) + "\n");
    await writeFile(join(directory, spec.base === "files" ? "说明.md" : "README.md"), content);
    const saved = await importDirectory(api, {
      directory, name, kind: spec.base, description: description ?? spec.description ?? "",
    });
    return { ...saved, kind, storageKind: spec.base };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

// Filter from the underlying native cursor, with a bounded scan per invocation.
// A page without matches may still have a nextOffset.
async function listTyped(api, { kind, offset = 0, limit = 30, query }, types) {
  const items = [];
  let cursor = offset, scanned = 0;
  do {
    const page = await api.json(api.query("/api/capsules", {
      kind: types[kind].base, query, limit: Math.min(20, limit - items.length), offset: cursor,
    }));
    for (const row of page.items) {
      const typed = await typedRecord(api, row, types);
      if (typed.kind === kind) items.push(typed);
    }
    scanned += page.items.length;
    if (page.nextOffset !== null && !(page.nextOffset > cursor)) throw new Error("类型查询游标无效");
    cursor = page.nextOffset;
  } while (cursor !== null && items.length < limit && scanned < 100);
  return { items, scanned, nextOffset: cursor };
}

export async function scopedDispatch(args, api, context, nativeDispatch) {
  const { command, values } = args;
  const custom = ["create", "list"].includes(command) && values.kind && !api.scope.kinds.includes(values.kind);
  if (!custom && !["stat", "ls", "list"].includes(command)) return nativeDispatch(args, api, context);
  const { types } = await skillRegistry(api);
  if (custom) {
    if (!Object.hasOwn(types, values.kind)) throw new Error("此 Skill 尚未注册该类型 " + values.kind);
    return command === "create" ? createTyped(api, args, context, types[values.kind]) : listTyped(api, values, types);
  }
  const result = await nativeDispatch(args, api, context);
  if (command === "stat") return typedRecord(api, result, types);
  if (!values.kind && Object.keys(types).length)
    result.items = await Promise.all(result.items.map(item => typedRecord(api, item, types)));
  return result;
}
