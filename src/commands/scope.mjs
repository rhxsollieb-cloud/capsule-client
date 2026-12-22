import { capsuleName } from "../system/paths.mjs";

const inheritedGroups = new Set(["capsules", "content", "database", "mounts", "versions", "leases", "system"]);
const inheritedCommands = new Set(["run", "journal-replay", "convert-skill", "office-write", "me", "whoami"]);

export function supportsScope(command) {
  if (["self-update", "client-updates", "cache", "run-space"].includes(command.name)) return false;
  return inheritedGroups.has(command.group) || inheritedCommands.has(command.name);
}

export function requireScopedCommand(command, { local = false } = {}) {
  if (!supportsScope(command))
    throw Object.assign(new Error((local ? "本地开发库不支持此宿主命令：" : "该命令属于外层宿主，不能在内部库执行：") + command.name), { code: "SCOPE_COMMAND_DENIED" });
}

// Only inspect the prefix, leaving lease-acquire --scope and run -- intact.
export function splitScope(argv, env) {
  let scope, mode;
  for (;;) {
    const first = argv[0];
    if (first === "--local" || first === "--remote") {
      if (mode) throw new Error("只能指定一个 --local 或 --remote 选项");
      mode = first.slice(2);
      argv = argv.slice(1);
    } else if (first === "--scope" || first?.startsWith("--scope=")) {
      if (scope) throw new Error("不能重复指定 --scope");
      const value = first === "--scope" ? argv[1] : first.slice("--scope=".length);
      if (!value || value.startsWith("--")) throw new Error("请在 --scope 后指定 Skill 名称");
      scope = capsuleName(value);
      argv = argv.slice(first === "--scope" ? 2 : 1);
    } else break;
  }
  mode ??= env.CAPSULE_SKILL_MODE ?? "remote";
  if (!["local", "remote"].includes(mode)) throw new Error("CAPSULE_SKILL_MODE 只能是 local 或 remote");
  if (env.CAPSULE_LOCAL_WORKSPACE !== undefined && mode !== "local")
    throw new Error("本地开发子进程不可切换到远程库");
  if (env.CAPSULE_SKILL_SCOPE !== undefined) {
    const inherited = capsuleName(env.CAPSULE_SKILL_SCOPE);
    if (scope && scope !== inherited)
      throw Object.assign(new Error("运行中的内部 Skill 不可切换作用域"), { code: "SCOPE_CHANGED" });
    scope = inherited;
  }
  if (env.CAPSULE_SCOPE_INCARNATION !== undefined && !scope)
    throw Object.assign(new Error("缺少运行中的内部 Skill 作用域"), { code: "SCOPE_CHANGED" });
  return { argv, scope, mode };
}
