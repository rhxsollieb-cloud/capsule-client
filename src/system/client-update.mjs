import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, realpath, rename, rm, symlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withCacheLock } from "../cache/lock.mjs";

const run = promisify(execFile);
const installation = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://github.com/rhxsollieb-cloud/capsule-client";
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|CAPSULE_)/iu.test(key))),
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "https",
  GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1",
};
const controls = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
  "-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "credential.helper="];

async function git(root, args, options = {}) {
  const { stdout } = await run("git", [...controls, ...args], { cwd: root, timeout: 12000, env: gitEnv, windowsHide: true, ...options });
  return stdout.trimEnd();
}
async function optional(root, ...args) {
  try { return await git(root, args); }
  catch (error) { if (error.code === 1) return ""; throw error; }
}
async function upstream(root) {
  // Read the commit from the fetched Git object database. A package version or
  // a stale release tag is not evidence that this particular build is current.
  try {
    await git(root, ["-c", "http.sslVerify=true", "-c", "http.followRedirects=false",
      "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head",
      "origin", "refs/heads/main:refs/remotes/origin/main"], { timeout: 10000 });
    return await git(root, ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"]);
  } catch {
    throw new Error("无法获取客户端主分支，已保留本机版本");
  }
}
function inUse() {
  const port = Number(process.env.CAPSULE_UI_PORT || 5183);
  return new Promise(resolve => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = busy => { socket.destroy(); resolve(busy); };
    socket.once("connect", () => done(true));
    socket.once("error", error => done(error.code !== "ECONNREFUSED"));
    socket.setTimeout(1500, () => done(true));
  });
}
function npmCommand() {
  const bin = dirname(process.execPath);
  const cli = [process.env.npm_execpath, join(bin, "node_modules/npm/bin/npm-cli.js"),
    resolve(bin, "../lib/node_modules/npm/bin/npm-cli.js")].find(path => path && /npm-cli\.js$/u.test(path) && existsSync(path));
  if (cli) return [process.execPath, [cli]];
  if (process.platform !== "win32") return ["npm", []];
  throw new Error("无法定位 npm，请通过 npm run client:update 执行");
}

async function prepareClient({ root, to, changed, stage }) {
  const index = join(stage, "index");
  const options = { env: { ...gitEnv, GIT_INDEX_FILE: index } };
  const source = join(stage, "source");
  await git(root, ["read-tree", to], options);
  // checkout-index uses Git-style directory separators even on Windows.
  const prefix = source.replaceAll(sep, "/") + "/";
  await git(root, ["checkout-index", "--all", "--prefix=" + prefix], options);
  const pkg = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
  if (pkg.name !== "capsule-client" || pkg.bin?.capsule !== "src/cli.mjs") throw new Error("客户端发布目录无效");
  const refresh = changed.some(file => ["package.json", "package-lock.json"].includes(file) || file.startsWith("vendor/"))
    || !existsSync(join(root, "node_modules"));
  const modules = join(source, "node_modules");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("CAPSULE_")));
  const setup = { cwd: source, windowsHide: true, env, timeout: 120000 };
  if (refresh) {
    const [npm, prefix] = npmCommand();
    await run(npm, [...prefix, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], setup);
  } else await symlink(join(root, "node_modules"), modules, "junction");
  await run(process.execPath, ["scripts/build-web.mjs"], setup);
  const { stdout } = await run(process.execPath, ["src/cli.mjs", "help", "--json"], setup);
  if (JSON.parse(stdout).name !== "capsule") throw new Error("新客户端未通过 CLI 检查");
  return refresh ? modules : undefined;
}

async function obstacles(root, branch, allowed, from, changed) {
  if (await git(root, ["rev-parse", "HEAD"]) !== from || await git(root, ["branch", "--show-current"]) !== branch)
    return "检查期间本机版本发生变化";
  if (await git(root, ["diff", "--cached", "--name-only", "-z"])) return "存在暂存内容";
  const tracked = await git(root, ["diff", "--name-only", "--no-renames", "-z", "HEAD"]);
  const untracked = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (!tracked && !untracked) return;
  if (!allowed) return "工作区有本机改动";
  const local = new Set([tracked, untracked].flatMap(paths => paths.split("\0")));
  if ([...local].some(file => file === "package-lock.json" || file.startsWith("vendor/"))) return "本机依赖版本有改动";
  if (local.has("package.json")) {
    const installed = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const original = JSON.parse(await git(root, ["show", from + ":package.json"]));
    for (const key of ["dependencies", "devDependencies", "overrides", "optionalDependencies", "peerDependencies", "workspaces"]) {
      if (JSON.stringify(installed[key]) !== JSON.stringify(original[key])) return "本机依赖清单有改动";
    }
  }
  if (changed.some(file => local.has(file))) return "新版与本机开发文件有重叠";
}

async function switchVersion(root, stage, modules, latest) {
  const installed = join(root, "node_modules"), backup = join(stage, "previous-modules");
  let saved = false, replaced = false;
  try {
    if (modules) {
      if (existsSync(installed)) {
        if (!(await lstat(installed)).isDirectory()) throw new Error("依赖目录需要人工核对");
        await rename(installed, backup);
        saved = true;
      }
      await rename(modules, installed);
      replaced = true;
    }
    await git(root, ["-c", "merge.autoStash=false", "merge", "--ff-only", "--no-autostash",
      "--no-overwrite-ignore", "--no-edit", latest]);
  } catch (error) {
    // A late hook or process timeout may already have advanced the ref.
    const head = await git(root, ["rev-parse", "HEAD"]).catch(() => null);
    if (head === latest) return;
    if (!head) throw new Error("无法核对更新结果，请保留并核对临时目录 " + stage, { cause: error });
    if (replaced) await rename(installed, modules);
    if (saved) await rename(backup, installed);
    throw new Error("客户端快进失败，已保留原版本，请核对本机 Git 状态", { cause: error });
  }
}

export async function updateClient({ root = installation, checkOnly = false, automatic = false,
  fetchMain = upstream, prepare = prepareClient, busy = inUse } = {}) {
  if (automatic && process.env.CAPSULE_AUTO_UPDATE === "0") return { state: "disabled" };
  root = await realpath(root);
  if (!existsSync(join(root, ".git"))) return { state: "unsupported", reason: "ZIP 安装需通过发行包更新" };
  const source = await git(root, ["remote", "get-url", "origin"]).catch(() => "");
  if (![origin, origin + ".git"].includes(source)) return { state: "unsupported", reason: "仅接受官方 HTTPS 仓库" };
  const gitDir = await git(root, ["rev-parse", "--absolute-git-dir"]);
  return withCacheLock(join(gitDir, "capsule-update.lock"), async () => {
    const current = await git(root, ["rev-parse", "HEAD"]);
    const branch = await git(root, ["branch", "--show-current"]);
    const allowed = Boolean(branch) && branch === await optional(root, "config", "--local", "--get", "capsule.autoUpdateBranch");
    if (branch !== "main" && !allowed) return { state: "deferred", current, reason: "当前分支未启用更新" };
    const latest = await fetchMain(root);
    if (!/^[a-f0-9]{40}$/u.test(latest)) throw new Error("客户端提交标识无效");
    const result = { current, latest };
    const defer = reason => ({ ...result, state: "deferred", reason });
    if (latest === current) return { ...result, state: "current" };
    if (await optional(root, "merge-base", current, latest) !== current) return defer("本机分支无法快进");
    if (checkOnly) return { ...result, state: "available" };
    const changed = (await git(root, ["diff", "--no-renames", "--name-only", "-z", current, latest])).split("\0").filter(Boolean);
    if (changed.some(file => /^(?:\.local(?:-internal)?|\.env|web\/vendor|node_modules)(?:\/|$)/iu.test(file)))
      return defer("更新涉及本机运行目录");
    const check = async () => (await busy()) ? "工作台正在运行，下次启动时更新"
      : obstacles(root, branch, allowed, current, changed);
    const reason = await check();
    if (reason) return defer(reason);
    const stage = await mkdtemp(join(gitDir, "capsule-check-"));
    let applied = false;
    try {
      const modules = await prepare({ root, from: current, to: latest, changed, stage });
      const changedDuringCheck = await check();
      if (changedDuringCheck) return defer(changedDuringCheck);
      await switchVersion(root, stage, modules, latest);
      applied = true;
      return { ...result, state: "updated", previous: current, current: latest };
    } finally {
      // Never remove the previous installation if a filesystem error prevented rollback.
      if (applied || !existsSync(join(stage, "previous-modules")))
        await rm(stage, { recursive: true, force: true });
    }
  }, { timeoutMs: automatic ? 180000 : 0 });
}

// Read-only identity for comparing a notification. Never fetch a ref supplied
// by the knowledge server, or treat a notification as permission to install.
export async function installedClient(root = installation) {
  if (!existsSync(join(root, ".git"))) {
    const { archiveCommit } = await import("./archive-commit.mjs");
    return { channel: "zip", current: /^[0-9a-f]{40}$/u.test(archiveCommit) ? archiveCommit : null };
  }
  const current = await git(root, ["rev-parse", "HEAD"]);
  const source = await git(root, ["remote", "get-url", "origin"]).catch(() => "");
  const branch = await git(root, ["branch", "--show-current"]);
  const enabled = branch && (branch === "main" || branch === await optional(root, "config", "--local", "--get", "capsule.autoUpdateBranch"));
  const channel = enabled && [origin, origin + ".git"].includes(source) ? "git" : "manual";
  // A newly updated clone can be ahead of the shared feed for one check
  // interval. Only inspect objects already present in this local repository.
  async function includes(revision) {
    if (!/^[0-9a-f]{40}$/u.test(revision)) return false;
    try {
      await git(root, ["merge-base", "--is-ancestor", revision, current], { env: { ...gitEnv, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" } });
      return true;
    } catch { return false; }
  }
  return { current, channel, includes };
}
