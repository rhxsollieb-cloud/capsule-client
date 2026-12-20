import { internalHelp } from "./catalog/internal.mjs";
import { commands, commandDefinition } from "./catalog.mjs";
import { parseArguments } from "./arguments.mjs";
import { requireScopedCommand } from "./scope.mjs";
import { dispatch } from "./dispatch.mjs";
import { skillRegistry } from "../skills/extensions.mjs";
import { channel } from "../skills/channel.mjs";

export function extensionCommand(argv) {
  if (!argv.length || argv[0].startsWith("-") || Object.hasOwn(commands, argv[0])) return undefined;
  if (internalHelp.commands.some(item => item.name === argv[0])) return parseArguments(argv, { scoped: true });
  const separator = argv.indexOf("--");
  const extension = argv.filter((value, index) => value !== "--json-errors" || separator >= 0 && index > separator);
  return { command: "scope-extension", extension, output: { jsonErrors: extension.length !== argv.length } };
}

export async function executeExtension(api, args, context) {
  if (args.command === "help") return internalHelp.commands.find(item => item.name === args.topic);
  const [name, ...rest] = args.extension;
  const registry = await skillRegistry(api);
  if (name === "extensions") {
    if (rest.length) throw new Error("extensions 无需额外参数");
    const { name, incarnation, commit, kinds, permissions } = api.scope;
    return { scope: name, name, incarnation, commit, kinds, permissions, ...registry };
  }
  if (name === "channel") {
    const { positional: [direction, source, target], values } = args;
    return channel(api, registry, { direction, name: source, target, token: values.token, path: values.path, dryRun: values["dry-run"] }, context.hooks);
  }
  if (!Object.hasOwn(registry.commands, name)) throw new Error("该作用域未注册命令 " + name);
  const spec = registry.commands[name];
  if (spec.skill) {
    const { runCapsule } = await import("../runtime/run.mjs");
    const result = await runCapsule(api.outer, api.scope.name, [spec.skill, ...rest], { childScope: api.scope });
    if (result.exitCode || result.logError) throw Object.assign(new Error(result.stderr || "扩展执行失败"), { result });
    return result;
  }
  const definition = commandDefinition(spec.command);
  requireScopedCommand(definition);
  const parsed = parseArguments([spec.command, ...(spec.kind ? ["--kind", spec.kind] : []), ...rest], { scoped: true });
  if (parsed.command === "help") return { name, ...spec, help: definition.help };
  if (parsed.output?.outFile || parsed.output?.raw) throw new Error("导出输出请使用原生命令");
  return dispatch(parsed, api, context);
}
