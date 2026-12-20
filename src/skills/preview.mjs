import { SkillManager } from "./manager.mjs";

export async function previewSkill(api, name, { stderr = process.stderr } = {}) {
  const manager = new SkillManager(api);
  const controller = new AbortController();
  const finish = () => controller.abort();
  const stop = new Promise(resolve => controller.signal.addEventListener("abort", resolve, { once: true }));
  process.once("SIGINT", finish);
  process.once("SIGTERM", finish);
  try {
    const identity = await api.json("/api/access/me");
    await api.json(api.path(name));
    const status = await manager.start(name, identity.principal?.id);
    const mode = api.config.development ? "local" : "remote";
    if (status.peer) return { name, mode, commit: status.commit, state: "running", url: status.session.url, reused: true };
    const session = manager.sessions.get(name);
    stderr.write(JSON.stringify({ mode, name, commit: status.commit, url: status.session.url }) + "\n");
    await Promise.race([stop, session.exited]);
    if (!controller.signal.aborted && session.state === "failed") throw new Error(session.error || "开发页面进程退出异常");
    return { name, mode, state: "stopped", commit: status.commit };
  } finally {
    process.off("SIGINT", finish);
    process.off("SIGTERM", finish);
    await manager.close();
  }
}
