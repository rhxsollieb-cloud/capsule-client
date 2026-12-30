import { workScope } from "../work/access.mjs";
import { operations, workingCopy } from "../work/service.mjs";
import { denied, invalid, key } from "../work/store.mjs";
import { withSkillApi } from "./remote.mjs";

export function skillWork({ scope, incarnation } = {}) {
  let account;
  async function call(op, input) {
    if (input?.scope !== undefined || input?.incarnation !== undefined || !scope && incarnation)
      throw invalid("请在创建工作客户端时固定内部库");
    const env = process.env;
    if (env.CAPSULE_SKILL_SCOPE && env.CAPSULE_SKILL_SCOPE !== scope) throw denied();
    return withSkillApi(env, {}, async outer => {
      const { serverUrl, home, token, connectionKey } = outer.config;
      const current = key(serverUrl, home, token, connectionKey);
      account ??= current;
      if (account !== current) throw denied();
      const api = scope ? await workScope(outer, scope, incarnation ?? env.CAPSULE_SCOPE_INCARNATION,
        op === "context" && !incarnation || input?.fresh === true) : outer;
      incarnation ??= api.scope?.incarnation;
      if (incarnation !== api.scope?.incarnation) throw denied();
      return workingCopy(api)[op](input);
    });
  }
  return Object.freeze(Object.fromEntries(operations.map(op => [op, input => call(op, input)])));
}
