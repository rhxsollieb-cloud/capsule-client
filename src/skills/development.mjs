import { lstat, mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { configuration } from "../config.mjs";
import { defaultClientHome } from "../system/clientHome.mjs";

const sibling = fileURLToPath(new URL("../../../capsule-server", import.meta.url));
const active = new Map();
const invalid = message => Object.assign(new Error(message), { code: "LOCAL_DEVELOPMENT_INVALID" });

function development(root, url, close) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(url) || Number(new URL(url).port) > 65535)
    throw invalid("本地 Skill 只能连接开发服务的 IPv4 回环地址");
  const home = join(root, "client");
  const environment = {
    CAPSULE_SKILL_MODE: "local",
    CAPSULE_LOCAL_WORKSPACE: root,
    CAPSULE_SERVER_URL: url,
    CAPSULE_CLIENT_HOME: home,
    CAPSULE_CONFIG_HOME: home,
    CAPSULE_ONLYOFFICE_URL: "http://127.0.0.1:8081",
    CAPSULE_CLIENT_URL: "http://127.0.0.1:5183",
  };
  // Stable local cache identity, separate from the process's ephemeral TCP port.
  // No account store, login refresh, bearer or lease from the remote environment.
  const config = configuration({ CAPSULE_SERVER_URL: "http://127.0.0.1:0", CAPSULE_CLIENT_HOME: home });
  config.development = { root, url, environment };
  return { config, close, environment };
}

async function owner(root) {
  return JSON.parse(await readFile(join(root, "server/locks/workspace/owner.json"), "utf8"));
}

// A foreground preview owns its service until stopped. Independent CLI commands
// may join it only while its precise workspace claim is still active.
async function preview(root) {
  try {
    const marker = JSON.parse(await readFile(join(root, "preview.json"), "utf8"));
    const identity = await owner(root);
    if (marker.pid === identity.pid && marker.id === identity.id && marker.url) {
      process.kill(identity.pid, 0);
      // Atomic with rmdir below. A late join retries opening the workspace.
      const claim = join(root, "preview-" + identity.id, process.pid + "." + randomUUID());
      await writeFile(claim, "", { mode: 0o600, flag: "wx" });
      return { url: marker.url, close: () => unlink(claim) };
    }
  } catch (error) {
    if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
  }
}

async function waitForGuests(directory) {
  for (;;) {
    try { await rmdir(directory); return; }
    catch (error) {
      if (!["ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
    }
    for (const file of await readdir(directory)) {
      const match = /^([1-9]\d*)\.[0-9a-f-]{36}$/u.exec(file);
      if (!match) throw invalid("开发会话目录含无法识别的文件");
      try { process.kill(Number(match[1]), 0); }
      catch (error) {
        if (error.code === "ESRCH") await unlink(join(directory, file)).catch(e => { if (e.code !== "ENOENT") throw e; });
        else if (error.code !== "EPERM") throw error;
      }
    }
    await wait(150);
  }
}

async function registerPreview(root, app) {
  const file = join(root, "preview.json");
  let guests;
  try {
    const identity = await owner(root);
    if (identity.pid !== process.pid) throw invalid("开发服务与工作区锁身份不匹配");
    const temporary = file + "." + identity.id;
    guests = join(root, "preview-" + identity.id);
    await mkdir(guests, { mode: 0o700 });
    await writeFile(temporary, JSON.stringify({ ...identity, url: app.url }), { mode: 0o600, flag: "wx" });
    await rename(temporary, file);
  } catch (error) {
    await app.close();
    throw error;
  }
  return { url: app.url, async close() {
    try {
      await waitForGuests(guests);
      await unlink(file);
    }
    finally { await app.close(); }
  } };
}

async function start(root, env, foreground) {
  const server = resolve(env.CAPSULE_SERVER_ROOT || process.env.CAPSULE_SERVER_ROOT || sibling, "src/application.mjs");
  const { createApplication } = await import(pathToFileURL(server).href).catch(cause => {
    throw Object.assign(invalid("本地模式需要 capsule-server 源码及依赖，请核对 CAPSULE_SERVER_ROOT：" + server), { cause });
  });
  for (const path of [root, join(root, "client"), join(root, "server")]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    if (!(await lstat(path)).isDirectory()) throw invalid("开发工作区必须为独立普通目录");
  }
  // Sibling CLI processes contend only for the server's normal workspace lock.
  // Retry a confirmed pre-start conflict, never a request or an uncertain write.
  const deadline = Date.now() + 30000;
  for (;;) {
    let app;
    try {
      app = createApplication({ home: join(root, "server"), host: "127.0.0.1", port: 0 });
    } catch (error) {
      if (error.code !== "WORKSPACE_BUSY" || Date.now() >= deadline) throw error;
      const current = await preview(root);
      if (current) return current;
      await wait(60);
      continue;
    }
    await app.start();
    return foreground ? registerPreview(root, app) : app;
  }
}

export async function openDevelopment(env = process.env, { foreground = false } = {}) {
  if (env.CAPSULE_LOCAL_WORKSPACE !== undefined) {
    const root = resolve(env.CAPSULE_LOCAL_WORKSPACE);
    if (!env.CAPSULE_LOCAL_WORKSPACE || !env.CAPSULE_CLIENT_HOME ||
        resolve(env.CAPSULE_CLIENT_HOME) !== join(root, "client"))
      throw invalid("子进程未继承匹配的开发工作区，拒绝连接");
    return development(root, env.CAPSULE_SERVER_URL, async () => {});
  }
  const root = resolve(env.CAPSULE_CLIENT_HOME || defaultClientHome(env), "development");
  let entry = active.get(root);
  if (!entry) {
    entry = { ready: start(root, env, foreground), users: 0 };
    active.set(root, entry);
  }
  entry.users++;
  let app;
  try { app = await entry.ready; }
  catch (error) { if (active.get(root) === entry) active.delete(root); throw error; }
  let closed = false;
  return development(root, app.url, async () => {
    if (closed) return;
    closed = true;
    if (--entry.users !== 0) return;
    active.delete(root);
    await app.close();
  });
}
