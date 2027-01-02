import { manifestAccess } from "./manifests.mjs";
import { workScope } from "../work/access.mjs";
import { operations, workingCopy } from "../work/service.mjs";
import { denied, invalid, key } from "../work/store.mjs";
import { withSkillApi } from "./remote.mjs";

export function accountGuard() {
  let account;
  return api => {
    const { serverUrl, home, token, connectionKey, development } = (api.outer ?? api).config;
    const current = key(serverUrl, home, token, connectionKey, development?.root);
    account ??= current;
    if (account !== current) throw denied();
  };
}

export function workInterface(call) {
  const work = Object.fromEntries(operations.map(op => [op, input => call(op, input)]));
  return Object.freeze({ ...work, ...manifestAccess(work) });
}

export function skillWork({ scope, incarnation } = {}, invalidate = () => {}, guard = accountGuard()) {
  async function call(op, input) {
    if (input?.scope !== undefined || input?.incarnation !== undefined || !scope && incarnation)
      throw invalid("请在创建工作客户端时固定内部库");
    const env = process.env;
    if (env.CAPSULE_SKILL_SCOPE && env.CAPSULE_SKILL_SCOPE !== scope) throw denied();
    return withSkillApi(env, {}, async outer => {
      guard(outer);
      const api = scope ? await workScope(outer, scope, incarnation ?? env.CAPSULE_SCOPE_INCARNATION,
        op === "context" && !incarnation || input?.fresh === true) : outer;
      incarnation ??= api.scope?.incarnation;
      if (incarnation !== api.scope?.incarnation) throw denied();
      const result = await workingCopy(api)[op](input);
      if (op === "wait" || op === "resolve" || op === "flush" && result.processed) invalidate();
      return result;
    });
  }
  return workInterface(call);
}
