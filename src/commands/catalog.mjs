import { group as capsules } from "./catalog/capsules.mjs";
import { group as content } from "./catalog/content.mjs";
import { group as database } from "./catalog/database.mjs";
import { group as mounts } from "./catalog/mounts.mjs";
import { group as versions } from "./catalog/versions.mjs";
import { group as office } from "./catalog/office.mjs";
import { group as skills } from "./catalog/skills.mjs";
import { group as system } from "./catalog/system.mjs";
import { group as admin } from "./catalog/admin.mjs";
import { group as leases } from "./catalog/leases.mjs";
import { group as auth } from "./catalog/auth.mjs";
import { presentationOptions } from "./catalog/options.mjs";

export const kinds = ["text", "image", "audio", "video", "excel", "word", "file", "files", "database", "code", "markdown"];
export const groups = [capsules, content, database, mounts, versions, office, skills, system, auth, admin, leases];
export const leaseWriteCommands = new Set(["update", "write", "write-details", "put", "put-batch", "remove-entry", "edit", "delete", "revert", "table-write", "office-write", "office-open", "office-save", "convert-skill"]);
const definitions = groups.flatMap((group) => group.commands.map((command) => [command.name, { ...command, group: group.id }]));
if (new Set(definitions.map(([name]) => name)).size !== definitions.length) throw new Error("CLI命令名称重复");
export const commands = Object.fromEntries(definitions);

export function commandDefinition(name) {
  if (!Object.hasOwn(commands, name)) {
    const hint = ["grants", "cap-protect", "grant-set"].includes(name) ? "capsule help cap-access" : "capsule help";
    throw Object.assign(new Error(`未知命令：${name}。使用 ${hint} 查看当前用法`), { code: "CLI_UNKNOWN_COMMAND" });
  }
  return commands[name];
}

export function optionDefinitions(name) {
  const options = { ...commandDefinition(name).options, ...presentationOptions };
  if (leaseWriteCommands.has(name) || ["lease-renew", "lease-release"].includes(name)) options.lease = { type: "string", nonempty: true };
  if (!["read", "details", "guide", "run"].includes(name)) delete options.raw;
  return options;
}
