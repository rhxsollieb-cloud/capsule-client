import { presentationOptions } from "./options.mjs";

const output = { ...presentationOptions };
delete output.raw;

export const internalHelp = {
  id: "internal", title: "Skill 扩展与通道",
  commands: [
    { name: "extensions", group: "internal", arity: [0, 0], options: output,
      help: "extensions\n查询宿主身份、版本、权限、标准类型、继承的通用命令、扩展类型、内部命令和通道钩子。可将 incarnation 传入 CAPSULE_SCOPE_INCARNATION 固定宿主身份。" },
    { name: "channel", group: "internal", arity: [2, 3],
      options: { ...output, token: { type: "string" }, path: { type: "string" }, "dry-run": { type: "boolean" } },
      help: "channel import|export 来源 [目标] [--path 挂载] (--dry-run | --token 来源版本)\n跨库复制前先预演并核对来源版本。导入与导出分别执行当前 Skill 的通道钩子。" },
  ],
};
