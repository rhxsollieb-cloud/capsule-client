import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createScopedClient } from "../api/scope.mjs";
import { synchronize } from "../cache/sync.mjs";
import { execute } from "../system/process.mjs";
import { prepareRun } from "./snapshot.mjs";
import { retirePrevious } from "./work-space.mjs";
import { saveRun } from "./logs.mjs";
import { productionReceiptPath, publishProductionReceipt } from "./productionJournal.mjs";
import { saveRemoteRun } from "./remoteLogs.mjs";
import { skillPaths } from "../storage/paths.mjs";
import { skillEnvironment } from "../skills/environment.mjs";
import { readRegistration } from "../skills/registry.mjs";

const activeInterfaceStates = new Set(["running", "starting", "stopping", "unknown"]);

async function recordResult(api, result, logCap) {
  const errors = result.logError || {};
  let localSaved = false;
  try {
    const saved = await saveRun(api.config.home, result);
    result.logDatabase = saved.database;
    localSaved = true;
  } catch (error) {
    errors.local = error.message;
  }
  if (logCap) {
    try {
      const saved = await saveRemoteRun(api, logCap, result);
      result.logCap = { name: logCap, commit: saved.commit };
    } catch (error) {
      errors.remote = error.message;
      if (error.eventId) result.logCap = { name: logCap, eventId: error.eventId };
    }
  }
  if (Object.keys(errors).length) result.logError = errors;
  if (logCap && localSaved) {
    try {
      await saveRun(api.config.home, result);
    } catch (error) {
      errors.local = error.message;
      result.logError = errors;
    }
  }
  return result;
}

export async function runCapsule(api, name, args = [], { logCap, journalCap, childScope, isolated = false } = {}) {
  if (childScope && (api.scope || childScope.name !== name))
    throw new Error("扩展命令必须来自当前作用域的宿主 Skill");
  const synced = await synchronize(api, name, { kind: "code" });
  // An extension runs its host's code and uses the host's existing installation,
  // while its isolated run log and child CLI belong to the requested scope.
  const runtime = childScope ? await createScopedClient(api.config, name, api.fetcher) : api;
  if (childScope && (childScope.incarnation !== runtime.scope.incarnation ||
      childScope.commit !== synced.commit || runtime.scope.commit !== synced.commit))
    throw Object.assign(new Error("扩展声明或宿主版本已变化，请重新读取"), { status: 409, code: "SCOPE_CHANGED" });
  const registration = await readRegistration(api.config, synced.name);
  if (!isolated && activeInterfaceStates.has(registration?.lastSession?.state) && registration.commit !== synced.commit)
    throw Object.assign(new Error("旧版协作页面仍在运行或状态未确认，本次未启动脚本。无需页面本机状态时可用 run 名称 --isolated -- 参数 独立运行新版，保留原页面。若要共享状态，请先保存修改，在原工作台选择「更新并重载」或执行 skill-reload。会话待核对时请先核实进程，再用 skill-stop 重置登记、skill-register 注册新版"), { status: 409, code: "SKILL_UPDATE_PENDING" });
  const id = randomUUID();
  const directory = join(runtime.config.home, "runs", id);
  await mkdir(directory, { recursive: true });
  const identity = {
    id,
    name: synced.name,
    commit: synced.commit,
    ...(isolated && { isolated: true }),
    directory,
    createdAt: new Date().toISOString(),
  };
  let result;
  let executionError;
  try {
    const trackInputs = process.env.CAPSULE_KEEP_RUN_WORK !== "1";
    const prepared = await prepareRun(api.config, synced, directory, { trackInputs });
    const paths = skillPaths(api.config, synced.name);
    const state = isolated ? join(paths.directory, "cli-state", synced.commit) : paths.state;
    await mkdir(state, { recursive: true });
    const environment = skillEnvironment({
      CAPSULE_SKILL_STATE: state,
      CAPSULE_SKILL_NAME: synced.name,
      CAPSULE_SKILL_COMMIT: synced.commit,
      CAPSULE_SKILL_CODE_SCOPE: api.scope?.name || "",
      CAPSULE_SKILL_MODE: "remote",
      ...(runtime.scope ? {
        CAPSULE_SKILL_SCOPE: runtime.scope.name,
        CAPSULE_SCOPE_INCARNATION: runtime.scope.incarnation,
        CAPSULE_SERVER_URL: api.config.serverUrl,
      } : {}),
      ...runtime.config.development?.environment,
    });
    delete environment.CAPSULE_PRODUCTION_RECEIPT;
    if (journalCap) environment.CAPSULE_PRODUCTION_RECEIPT = productionReceiptPath(directory);
    const execution = await execute(process.execPath, [prepared.entry, ...args], {
      cwd: prepared.work,
      check: false,
      env: environment,
    });
    result = { ...identity, ...execution };
    if (!execution.exitCode && trackInputs) {
      result.workPolicy = "verified-copy-v1";
      try { await retirePrevious(runtime.config.home, result, prepared.inputs); }
      catch (error) { result.workWarning = "未完成旧工作副本回收，请核对本机运行空间：" + error.message; }
    }
    if (execution.exitCode && /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ModuleNotFoundError|No module named|command not found|spawn .+ ENOENT/.test(execution.stderr))
      result.stderr += "\n[Capsule] skill缺少模块或本机工具。请按SKILL.md核对依赖和路径；客户端不会自动安装。\n";
  } catch (error) {
    executionError = error;
    result = { ...identity, error: error.message };
  } finally {
    await rm(join(directory, "snapshot"), { recursive: true, force: true });
  }
  if (journalCap) {
    try {
      const written = await publishProductionReceipt(runtime, journalCap, identity, { optional: true });
      if (written) result.journal = written;
    } catch (error) {
      result.journal = { name: journalCap, receipt: productionReceiptPath(directory),
        ...(error.eventId ? { eventId: error.eventId } : {}) };
      result.logError = { journal: error.message };
    }
  }
  await recordResult(runtime, result, logCap);
  if (executionError) {
    executionError.result = result;
    throw executionError;
  }
  return result;
}
