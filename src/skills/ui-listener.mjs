import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// A hint, never a forwarding target. Only publish a URL for a socket we bound.
// Keep the private API prefix and authorizations independent of this origin.
export async function listenSkillUI(server, { owner, incarnation } = {}, state = process.env.CAPSULE_SKILL_STATE) {
  const key = owner && incarnation && state &&
    createHash("sha256").update(JSON.stringify([owner, incarnation])).digest("hex");
  const file = key && join(state, "ui-port-" + key);
  const saved = file && Number(await readFile(file, "utf8").catch(() => ""));
  const preferred = Number.isInteger(saved) && saved >= 1024 && saved <= 65535 ? saved : 0;
  async function listen(port) {
    server.listen({ port, host: "127.0.0.1", exclusive: true });
    await once(server, "listening");
  }
  try { await listen(preferred); }
  catch (error) {
    if (!preferred || !["EADDRINUSE", "EACCES"].includes(error.code)) throw error;
    await listen(0);
  }
  const { port } = server.address();
  if (file && port !== preferred) {
    const temporary = file + "." + randomUUID();
    try {
      await writeFile(temporary, String(port), { flag: "wx", mode: 0o600 });
      await rename(temporary, file);
    } catch {
      // A read-only state directory should not prevent a usable local session.
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  return "http://127.0.0.1:" + port + "/";
}
