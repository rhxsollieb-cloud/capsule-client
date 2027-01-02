import { Readable } from "node:stream";
import { adminOperation } from "../operations/admin.mjs";
import { readActivity, heartbeatActivity, releaseActivity } from "../operations/activity.mjs";
import { whereCapsule } from "../operations/discovery.mjs";
import { queryCapsule } from "../operations/query.mjs";
import { contentLease } from "../operations/leases.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { createScopedClient } from "../api/scope.mjs";
import { parseArguments } from "../commands/arguments.mjs";
import { contentReader } from "./stream.mjs";

const read = new Set(["read", "details", "entries", "where", "history", "event", "events", "position", "get"]);
const writes = new Set(["create", "import", "import-batch", "mount", "move", "unmount", "rename", "update", "write",
  "write-details", "put", "put-batch", "remove-entry", "revert", "copy"]);

// Keep online metadata and position transactions on the same path as the CLI.
// This is a fixed-scope data interface, never a dispatcher for other Skills.
export function skillOperations(session, checkScope) {
  const call = (signal, fn) => session.connect(signal, fn);
  function scoped(fn, signal) {
    return call(signal, api => {
      if (process.env.CAPSULE_SKILL_SCOPE && process.env.CAPSULE_SKILL_SCOPE !== api.scope?.name)
        throw Object.assign(new Error("内部 Skill 不可切换作用域"), { code: "SCOPE_CHANGED" });
      return fn(api);
    });
  }
  async function execute(argv, options = {}) {
    const { input, cache } = checkScope(options);
    if (!Array.isArray(argv) || !argv.every(v => typeof v === "string") ||
        !read.has(argv[0]) && !writes.has(argv[0])) throw new Error("请使用 SDK 支持的原生内容或位置命令");
    const args = parseArguments(argv, { scoped: true });
    if (args.output || args.command !== argv[0]) throw new Error("SDK 直接返回对象，不接受帮助和输出选项");
    if (cache !== undefined && (args.command !== "put" || typeof cache !== "boolean"))
      throw new Error("只有单文件 put 支持 cache 布尔选项");
    const { dispatch } = await import("../commands/dispatch.mjs");
    const stdin = Readable.from(input === undefined ? [] : [input]);
    return scoped(async api => {
      if (api.scope && args.command === "create")
        api = await createScopedClient(api.outer.config, api.scope.name, api.fetcher, api.scope.incarnation);
      try {
        return await dispatch(args, api, { stdin, stderr: process.stderr, env: process.env, cacheUpload: cache });
      } finally {
        if (writes.has(args.command) && !args.values["dry-run"]) session.invalidate();
      }
    });
  }
  return {
    execute,
    access(name) {
      return scoped(api => {
        if (api.scope) throw new Error("权限查询只能用于外层库");
        return adminOperation(api, "cap-access", { name: capsuleName(name) });
      });
    },
    query(name, options = {}) {
      const input = checkScope(options);
      return scoped(api => queryCapsule(api, name, input), input.signal);
    },
    entries(name, options = {}) {
      const { directory, limit, offset, signal } = checkScope(options);
      const page = { limit, offset, directory: directory ? entryPath(directory) : directory };
      return call(signal, api => api.json(api.path(capsuleName(name), "entries", page), "GET", undefined, {}, { signal }));
    },
    where(name, options = {}) {
      const { limit, offset, signal } = checkScope(options);
      return call(signal, api => whereCapsule(api, name, { limit, offset }, { signal }));
    },
    withContent(name, options = {}, consume) {
      const { entry, signal } = checkScope(options);
      return call(signal, contentReader(name, entry, options, consume));
    },
    withLease(name, action) {
      if (typeof action !== "function") throw new TypeError("编辑占用需要操作函数");
      return scoped(async api => {
        const { lease, verify, close } = await contentLease(api, name);
        try { return await action(lease, verify); }
        finally {
          await close().catch(() => process.stderr.write("释放编辑占用失败，等待到期\n"));
        }
      });
    },
    activity: Object.freeze({
      read: input => scoped(api => readActivity(api, input)),
      heartbeat: input => scoped(api => heartbeatActivity(api, input)),
      release: input => scoped(api => releaseActivity(api, input)),
      me: () => scoped(async api => {
        const { principal } = await adminOperation(api.outer ?? api, "me");
        return { principal };
      }),
    }),
  };
}
