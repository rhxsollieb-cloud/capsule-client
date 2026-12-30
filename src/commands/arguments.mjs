import { commandDefinition, groups, optionDefinitions } from "./catalog.mjs";
import { validateValues } from "./validation.mjs";
import { internalHelp } from "./catalog/internal.mjs";
import { splitScope } from "./scope.mjs";

function parseHelp(rest) {
  const json = rest.includes("--json");
  const topics = rest.filter((value) => value !== "--json");
  if (topics.length > 1 || topics.some((value) => value.startsWith("-")))
    throw new Error("help只接受一个命令或帮助组，可追加--json");
  return { command: "help", topic: topics[0], ...(json ? { helpJson: true } : {}) };
}

function optionValue(key, parameter, definition) {
  if (definition.type === "integer") {
    const number = Number(parameter);
    if (!/^-?\d+$/u.test(parameter) || !Number.isSafeInteger(number) || number < definition.minimum || number > definition.maximum)
      throw new Error(`参数 --${key} 需为 ${definition.minimum}..${definition.maximum} 的有效整数`);
    return number;
  }
  return parameter;
}

function presentation(values) {
  const output = {};
  for (const [flag, key] of [["fields", "fields"], ["raw", "raw"], ["max-chars", "maxChars"], ["out", "outFile"], ["json-errors", "jsonErrors"]]) {
    if (values[flag] !== undefined) { output[key] = values[flag]; delete values[flag]; }
  }
  if (output.raw && (output.fields !== undefined || output.outFile !== undefined)) throw new Error("--raw不能同时使用--fields或--out");
  if (output.fields !== undefined) {
    const fields = output.fields.split(",").map((field) => field.trim());
    if (fields.some((field) => !field || /[\x00-\x1f]/.test(field) || ["__proto__", "constructor", "prototype"].includes(field)))
      throw new Error("--fields需要有效的逗号分隔字段名称");
    output.fields = [...new Set(fields)];
  }
  if (output.outFile !== undefined && !output.outFile) throw new Error("--out不能为空");
  return output;
}

export function parseArguments(argv, { scoped = false } = {}) {
  // Direct programmatic callers may pass the same leading selector as the CLI.
  // The CLI itself resolves the prefix before deciding whether a Skill extension applies.
  if (!scoped && (["--remote", "--local", "--scope"].includes(argv[0]) || argv[0]?.startsWith("--scope="))) {
    const request = splitScope(argv, {});
    if (request.scope && !request.argv.length) throw new Error("--scope 需要内部库命令，请使用 capsule help extensions 查看说明");
    return { ...parseArguments(request.argv, { scoped: Boolean(request.scope) }),
      ...(request.scope ? { scope: request.scope } : {}), mode: request.mode };
  }
  const [command = "help", ...rest] = argv;
  if (["help", "--help", "-h"].includes(command)) return parseHelp(rest);
  const group = groups.find((item) => item.id === command);
  if (group) {
    if (["--help", "-h"].includes(rest[0])) return parseHelp([command, ...rest.slice(1)]);
    const entry = group.commands.find((item) => item.name === rest[0]);
    const usage = entry ? `请直接使用 capsule ${entry.name}。` : "";
    const hint = group.id === "mounts" ? "查看下级用 ls /父路径，挂载已有胶囊用 mount 名称 完整路径。" :
      group.id === "capsules" ? "查看下级用 ls /父路径。" : "";
    throw Object.assign(new Error(`${command} 是帮助组。${usage}${hint}查看用法请用 capsule help ${command}`), { code: "CLI_UNKNOWN_COMMAND" });
  }
  const internal = scoped && internalHelp.commands.find(item => item.name === command);
  const definition = internal || commandDefinition(command);
  const definitions = internal ? internal.options : optionDefinitions(command);
  const positional = [];
  const values = {};
  const runtimeArgs = [];
  let helpRequested = false;
  let helpJson = false;
  for (let index = 0; index < rest.length; index++) {
    const value = rest[index];
    if (value === "--") {
      const remaining = rest.slice(index + 1);
      if (command === "run") runtimeArgs.push(...remaining);
      else positional.push(...remaining);
      break;
    }
    if (value === "--help" || value === "-h") { helpRequested = true; continue; }
    if (value === "--json") { helpJson = true; continue; }
    if (!value.startsWith("--")) { positional.push(value); continue; }
    const split = value.indexOf("=");
    const key = value.slice(2, split < 0 ? undefined : split);
    if (!Object.hasOwn(definitions, key))
      throw Object.assign(new Error(`命令 ${command} 不支持 --${key}。使用 capsule help ${command} 查看参数`), { code: "CLI_UNKNOWN_OPTION" });
    if (Object.hasOwn(values, key)) throw new Error(`参数 --${key} 重复`);
    const option = definitions[key];
    if (option.type === "boolean") {
      const boolean = split < 0 ? "true" : value.slice(split + 1);
      if (!["true", "false"].includes(boolean)) throw new Error(`参数 --${key} 只接受true/false`);
      values[key] = boolean === "true";
      continue;
    }
    const parameter = split < 0 ? rest[++index] : value.slice(split + 1);
    if (parameter === undefined || (split < 0 && parameter.startsWith("--"))) throw new Error(`参数 --${key} 缺少值`);
    values[key] = optionValue(key, parameter, option);
  }
  if (helpRequested) return { command: "help", topic: command, ...(helpJson ? { helpJson: true } : {}) };
  if (helpJson) throw new Error("命令 " + command + " 的--json仅与--help一起使用");
  const [min, max] = definition.arity;
  if (command === "list" && positional[0]?.startsWith("/"))
    throw new Error("查看直属下级用 ls /父路径，搜索整棵子树用 search /父路径。list 查询全库概要");
  if (positional.length < min || positional.length > max)
    throw new Error(`命令 ${command} 需要 ${min === max ? min : `${min}–${max}`} 个位置参数`);
  const output = presentation(values);
  if (internal) return { command: "scope-extension", extension: [command], positional, values,
    ...(Object.keys(output).length ? { output } : {}) };
  validateValues(command, values, positional, { scoped });
  return { command, positional, values, runtimeArgs, ...(Object.keys(output).length ? { output } : {}) };
}
