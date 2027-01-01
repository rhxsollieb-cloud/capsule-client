// Skill SDK. Only the transfer functions cross the storage boundary.
import { workingCopy, operations } from "../work/service.mjs";
import { createScopedClient } from "../api/scope.mjs";
import { configuredConnection } from "../operations/auth.mjs";
import { renewProjectLogin } from "../connection/project-login.mjs";
import { parseArguments } from "../commands/arguments.mjs";
import { executeExtension, extensionCommand } from "../commands/extensions.mjs";
import { dispatch } from "../commands/dispatch.mjs";
import { requireScopedCommand } from "../commands/scope.mjs";
import { commandDefinition } from "../commands/catalog.mjs";
import { channel } from "./channel.mjs";
import { skillRegistry } from "./extensions.mjs";

export { runTransfer } from "../../web/transfer-hooks.mjs";
export { createSkillClient } from "./client.mjs";
export { listenSkillUI } from "./ui-listener.mjs";

export async function openSkill({ env = process.env, hooks = [] } = {}) {
  const name = env.CAPSULE_SKILL_SCOPE || env.CAPSULE_SKILL_NAME;
  if (!name) throw new Error("请从 Capsule 启动此 Skill");
  const mode = env.CAPSULE_SKILL_MODE ?? "remote";
  if (!["local", "remote"].includes(mode) || (env.CAPSULE_LOCAL_WORKSPACE !== undefined && mode !== "local"))
    throw new Error("Skill 运行模式不匹配");
  const development = mode === "local" ? await (await import("./development.mjs")).openDevelopment(env) : undefined;
  let api, closed = false;
  try {
    const config = development?.config ?? await renewProjectLogin(configuredConnection(env), env);
    api = await createScopedClient(config, name);
    if (env.CAPSULE_SCOPE_INCARNATION && api.scope.incarnation !== env.CAPSULE_SCOPE_INCARNATION)
      throw new Error("工作区身份发生变化，请重新打开 Skill");
  } catch (error) {
    await development?.close();
    throw error;
  }
  function check() { if (closed) throw new Error("Skill 开发会话已关闭"); }
  return Object.freeze({
    name, mode,
    work: Object.freeze(Object.fromEntries(operations.map(op => [op, input => {
      check();
      return workingCopy(api)[op](input);
    }]))),
    async close() { if (!closed) { closed = true; await development?.close(); } },
    registry() { check(); return skillRegistry(api); },
    async execute(argv) {
      check();
      const context = { env, stdin: process.stdin, stderr: process.stderr, hooks };
      const extension = extensionCommand(argv);
      if (extension) return executeExtension(api, extension, context, dispatch);
      const args = parseArguments(argv, { scoped: true });
      requireScopedCommand(commandDefinition(args.command));
      if (args.output) throw new Error("SDK 直接返回对象，请在调用方处理显示和文件输出");
      return dispatch(args, api, context);
    },
    async transfer(input) { check(); return channel(api, await skillRegistry(api), input, hooks); },
  });
}
