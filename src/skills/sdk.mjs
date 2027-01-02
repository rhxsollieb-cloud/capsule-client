import { createRequire } from "node:module";
import { workingCopy } from "../work/service.mjs";
import { workInterface } from "./work.mjs";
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
export { openSkillWorkspace } from "./workspace-client.mjs";
export { createSkillClient } from "./client.mjs";
export { listenSkillUI } from "./ui-listener.mjs";
export { readRequestBody } from "../system/request-body.mjs";

// Resolve only the supported host packages. Do not accept filesystem paths,
// package subpaths, or arbitrary modules from workbench input.
export function loadHostDependency(name) {
  if (!["playwright", "xlsx", "yauzl"].includes(name)) throw new Error("未提供此宿主依赖");
  try {
    return createRequire(import.meta.url)(name);
  } catch (cause) {
    throw Object.assign(new Error("当前客户端缺少可用的宿主依赖 " + name, { cause }),
      { code: "HOST_DEPENDENCY_UNAVAILABLE" });
  }
}

// Each caller owns its renderer hooks. Do not load Markdown for unrelated Skills.
export function createMarkdownParser() {
  const MarkdownIt = createRequire(import.meta.url)("markdown-it");
  return new MarkdownIt({ html: false, maxNesting: 32 });
}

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
    work: workInterface((op, input) => {
      check();
      return workingCopy(api)[op](input);
    }),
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
