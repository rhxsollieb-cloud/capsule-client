import { internalHelp } from "./catalog/internal.mjs";
import { requireScopedCommand, supportsScope } from "./scope.mjs";
import { commands, commandDefinition, groups, optionDefinitions } from "./catalog.mjs";

const commonNotes = "通用输出：--fields 字段列表；--max-chars 512..200000（默认12000）；--out JSON文件（拒绝覆盖）；--json-errors 输出机器错误。read/details/guide 主题正文和 run 子程序输出另支持 --raw。\n正文与JSON输入的文件参数接受-，从标准输入有界读取。实体token与位置子树token分别使用；超时先查事件或组织回执，不自动重放。cap内容写入可用--lease或CAPSULE_LEASE_TOKEN携编辑占用凭证；租约不代替原token，20秒到期、每5秒续租，完成后立即释放。";

function machineCommand(command) {
  return { name: command.name, group: command.group, arity: command.arity, ...(command.offline ? { offline: true } : {}), options: optionDefinitions(command.name), help: command.help };
}

export function help(topic, { json = false, scope, mode } = {}) {
  if (topic === "skill-sdk") {
    const guide = { topic, title: "远程 Skill 开发 SDK", command: "capsule guide skill-sdk --raw" };
    return json ? JSON.stringify(guide, null, 2) + "\n" : guide.title + "\n" + guide.command + "\n";
  }
  const local = mode === "local";
  const notes = local ? commonNotes.replace("--lease或CAPSULE_LEASE_TOKEN", "--lease") +
    "\n本地开发不读取线上身份或占用凭证。跨命令使用编辑占用时，请先运行 capsule --local dev Skill名 保持服务在线。" : commonNotes;
  const prefix = (local ? "capsule --local" : "capsule") + (scope ? " --scope " + JSON.stringify(scope) : "");
  const available = scope || local ? groups.map((group) => ({
    ...group, ...(group.id === "admin" ? { title: "当前身份" } : {}),
    commands: group.commands.filter((item) => supportsScope(commandDefinition(item.name)) || (!scope && item.name === "dev")),
  })).filter((group) => group.commands.length) : groups;
  if (scope) available.push(internalHelp);
  const internal = internalHelp.commands.find((item) => item.name === topic);
  if (internal) return json ? JSON.stringify(internal, null, 2) + "\n" : `${scope ? prefix : prefix + " --scope Skill名"} ${internal.help}\n`;
  if (topic && Object.hasOwn(commands, topic)) {
    const command = commandDefinition(topic);
    if (scope || (local && command.name !== "dev")) requireScopedCommand(command, { local: local && !scope });
    return json ? JSON.stringify(machineCommand(command), null, 2) + "\n" : `${prefix} ${command.help}\n${notes}\n`;
  }
  const group = available.find((item) => item.id === topic);
  if (topic && !group) throw new Error("未知命令或帮助组：" + topic);
  if (json) return JSON.stringify(group
    ? { group: group.id, title: group.title, commands: group === internalHelp ? group.commands : group.commands.map((item) => machineCommand(commandDefinition(item.name))) }
    : { name: "capsule", helpVersion: 1, ...(mode ? { mode } : {}), ...(scope ? { scope } : {}), groups: available.map((item) => ({ id: item.id, title: item.title, commands: item.commands.map((command) => ({ name: command.name, summary: command.help.split("\n").at(-1) })) })) }, null, 2) + "\n";
  const lines = group
    ? [`帮助组 ${group.id}（${group.title}）`, ...group.commands.flatMap((item) =>
      item.help.split("\n").filter((line, i) => !i || line.startsWith(item.name + " ")).map(line => "  " + line))]
    : available.map((item) => `  [${item.id}] ${item.title}\n    ${item.commands.map((command) => command.name).join("  ")}`);
  const navigation = !group || ["capsules", "mounts", "content"].includes(group.id)
    ? "查直属下级用 ls /父路径，按名称找路径用 where 名称。list 查全库概要，entries 列胶囊内部文件。\n" +
      "跨文档查正文用 search /父路径 --text 关键词，查单个胶囊用 query 名称 --text 关键词。\n" +
      "批量导入用 import-batch，修改多篇正文用 edit --prepare，上传多个附件用 put-batch，整理位置用 organize --prepare。\n" +
      `新建下级文档用 ${prefix} create 课程笔记.md --kind markdown --into /课程。挂载已有胶囊用 mount。\n` : "";
  const modeNote = "默认 --remote 连接已配置服务。--local 使用独立的本地开发库，也可用 CAPSULE_SKILL_MODE=local 或 remote。";
  const introduction = scope
    ? "内部库按 Skill 身份隔离。用 extensions 查看已注册的类型和命令。内部 paths 和 doctor 先向当前服务核对身份。"
    : "使用 capsule --scope Skill名 命令 [参数] 操作独立的内部胶囊库。";
  const login = local || scope ? "" : "首次连接使用 capsule connection 和 capsule login，capsule me 核对身份。\n";
  return `用法：${prefix} 命令 [参数]\n${navigation}执行命令时省略帮助组名。使用 ${prefix} help 组或命令 查看分层帮助，追加 --json 取得机器声明。\n${modeNote}\n${introduction}\n版本：capsule --version\n\n${lines.join(group ? "\n" : "\n\n")}\n\n${login}${notes}\n`;
}
