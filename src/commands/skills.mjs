import { capsuleName } from "../system/paths.mjs";
import { localSkillAction } from "../skills/local-client.mjs";

export async function skillCommand(api, { command, positional }, context) {
  if (command === "dev") {
    const { previewSkill } = await import("../skills/preview.mjs");
    return previewSkill(api, capsuleName(positional[0]), context);
  }
  return localSkillAction(api.config, command, capsuleName(positional[0]));
}
