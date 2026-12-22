import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { capsuleName } from "../system/paths.mjs";
import { join } from "node:path";

function contentLocation(home) {
  const file = join(home, "client.sqlite");
  const original = join(home, "content-cache");
  if (!existsSync(file)) return original;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='content_budget'").get()) return original;
    return db.prepare("SELECT location FROM content_budget WHERE id=1").get()?.location ?? original;
  } finally { db.close(); }
}

export function clientPaths(config) {
  return {
    home: config.home,
    database: join(config.home, "client.sqlite"),
    cache: join(config.home, "cache"),
    contentCache: contentLocation(config.home),
    runs: join(config.home, "runs"),
    skills: join(config.home, "skills"),
    serverUrl: config.development?.url || config.serverUrl,
    ...(config.development ? { mode: "local", workspace: config.development.root } : {}),
    clientUrl: config.clientUrl || "http://127.0.0.1:5183",
  };
}

export function skillPaths(config, name) {
  const key = createHash("sha256").update(config.serverUrl + "\0" + capsuleName(name)).digest("hex");
  const directory = join(config.home, "skills", key);
  return { directory, state: join(directory, "state") };
}
