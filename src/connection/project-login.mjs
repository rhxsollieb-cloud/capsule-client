import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withCacheLock } from "../cache/lock.mjs";
import { Authentication, configuredConnection } from "../operations/auth.mjs";
import { localAuthentication } from "./local-auth.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/u, "");
const privateDir = join(project, ".local");
const run = promisify(execFile);

export async function renewProjectLogin(config, env) {
  if (process.platform !== "darwin" || config.identitySource !== "session" ||
      !(Date.parse(config.sessionExpiresAt) <= Date.now()) ||
      env.CAPSULE_CONFIG_HOME || env.CAPSULE_CLIENT_HOME || env.CAPSULE_CLIENT_URL || env.CAPSULE_UI_PORT)
    return config;

  let account;
  try { account = JSON.parse(await readFile(join(privateDir, "keychain-login.json"), "utf8")); }
  catch (error) { if (error.code === "ENOENT") return config; throw error; }
  if (account.serverUrl !== config.serverUrl || !account.username || !account.userId) return config;

  return withCacheLock(join(privateDir, "keychain-login.lock"), async () => {
    const auth = new Authentication({ env });
    const current = auth.store.read();
    if (current?.serverUrl !== account.serverUrl || current.session?.principal?.id !== account.userId ||
        current.session.principal.username !== account.username)
      return config;
    if (current.session.token !== config.token) return configuredConnection(env);

    const service = `capsule-client:${project}:${account.serverUrl}`;
    const { stdout } = await run("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account.username, "-w"]);
    const input = { serverUrl: account.serverUrl, username: account.username, expectedUserId: account.userId,
      password: stdout.replace(/\n$/u, "") };
    await localAuthentication(auth, "login", input) ?? await auth.login(input);
    return configuredConnection(env);
  });
}
