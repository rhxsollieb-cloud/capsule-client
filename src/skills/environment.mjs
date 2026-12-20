import { fileURLToPath } from "node:url";

export function skillEnvironment(values = {}) {
  const environment = {};
  const privateKeys = new Set(["CAPSULE_TOKEN", "CAPSULE_LEASE_TOKEN", "CAPSULE_ONLYOFFICE_JWT_SECRET"]);
  for (const source of [process.env, values]) {
    for (const [key, value] of Object.entries(source)) {
      const normalized = key.toUpperCase();
      if (!privateKeys.has(normalized))
        environment[process.platform === "win32" ? normalized : key] = value;
    }
  }
  environment.CAPSULE_CLIENT_CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));
  environment.CAPSULE_SKILL_SDK = new URL("./sdk.mjs", import.meta.url).href;
  return environment;
}
