import { accountGuard, skillWork } from "./work.mjs";
import { boundClient } from "./client.mjs";
import { localSkillAction } from "./local-client.mjs";
import { withSkillApi } from "./remote.mjs";

// One pair per window or command. Pin the internal library before exposing
// either client to business code. Do not cache a failed login across retries.
export async function openSkillWorkspace({ scope = process.env.CAPSULE_SKILL_SCOPE ?? process.env.CAPSULE_SKILL_NAME, incarnation } = {}) {
  if (!scope) throw new Error("请从 Capsule 启动 Skill 或指定宿主名称");
  const guard = accountGuard();
  const context = await skillWork({ scope, incarnation }, undefined, guard).context();
  if (!context.incarnation || context.scope !== scope) throw new Error("无法确认 Skill 内部库身份");
  const local = boundClient({ scope, incarnation: context.incarnation }, guard);
  const createReader = () => boundClient({}, guard);
  // A CLI may attach only to its own registered UI, never to a different
  // Skill or a different checkout's private state directory.
  const { CAPSULE_SKILL_NAME: name, CAPSULE_SKILL_COMMIT: commit, CAPSULE_SKILL_STATE: state } = process.env;
  async function startUI() {
    if (!name || name !== scope || !commit || !state || process.env.CAPSULE_SKILL_SCOPE ||
        process.env.CAPSULE_SKILL_MODE === "local" || process.env.CAPSULE_LOCAL_WORKSPACE !== undefined)
      throw new Error("请从已登记的远程 Skill 本身连接工作台");
    return withSkillApi(process.env, {}, async api => {
      guard(api);
      const desk = await localSkillAction(api.config, "skill-start", name);
      if (desk.name !== name || desk.state !== "running" || desk.commit !== commit ||
          desk.latestCommit !== commit || desk.cli?.state !== state ||
          !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(desk.session?.url))
        throw Object.assign(new Error("工作台和命令的版本或状态目录不一致，请保存草稿后更新并重载"), { code: "UI_VERSION_CHANGED" });
      return { url: desk.session.url, commit };
    });
  }
  return Object.freeze({ scope, incarnation: context.incarnation, local, work: local.work, root: createReader(), createReader, startUI });
}
