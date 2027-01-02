import { requireScopedCommand } from "./scope.mjs";
import { scopedDispatch } from "../skills/extensions.mjs";
import { commandDefinition, leaseWriteCommands } from "./catalog.mjs";
import { createScopedClient } from "../api/scope.mjs";
import { capsuleCommand } from "./capsules.mjs";
import { dataCommand } from "./data.mjs";
import { detailsCommand } from "./details.mjs";
import { discoveryCommand } from "./discovery.mjs";
import { eventCommand } from "./events.mjs";
import { guideCommand } from "./guide.mjs";
import { managementCommand } from "./management.mjs";
import { mountCommand } from "./mounts.mjs";
import { officeSessionCommand } from "./office-session.mjs";
import { organizationCommand } from "./organization.mjs";
import { skillCommand } from "./skills.mjs";
import { structuredWriteCommand } from "./structured-write.mjs";
import { editCommand } from "./edit.mjs";
import { readActivity } from "../operations/activity.mjs";
import { readTable } from "../database/tables.mjs";
import { synchronize } from "../cache/sync.mjs";
import { doctor } from "../runtime/doctor.mjs";
import { adminCommand } from "./admin.mjs";
import { leaseCommand } from "./leases.mjs";
import { leasedApi } from "../operations/leases.mjs";
import { authCommand } from "./auth.mjs";
import { copyCommand } from "./copy.mjs";
import { importCommand } from "./import.mjs";
import { importBatchCommand } from "./import-batch.mjs";

import { putBatchCommand } from "./put-batch.mjs";
import { refreshAfterWrite } from "./write-cache.mjs";
import { createAndMount } from "../operations/create.mjs";

import { workCommand } from "./work.mjs";

const handlers = {
  work: workCommand,
  runSpace: async (_api, { values }, { env } = {}) => {
    const { runSpace } = await import("../runtime/work-space.mjs");
    const { configuration } = await import("../config.mjs");
    return runSpace(configuration(env), values.apply);
  },
  cache: async (_api, { values }, { env } = {}) => {
    const { manageCache } = await import("../cache/management.mjs");
    const { configuration } = await import("../config.mjs");
    return manageCache(configuration(env), { limitGB: values["limit-gb"], moveTo: values["move-to"],
      resetLocation: values["reset-location"], clear: values.clear, dryRun: values["dry-run"], revision: values.revision });
  },
  clientNotices: async (api, { values }) => {
    const { clientNotices } = await import("../system/client-notices.mjs");
    return clientNotices()(api, { after: values.after, manual: true });
  },
  clientUpdate: async (_api, { values }) => {
    const { updateClient } = await import("../system/client-update.mjs");
    return updateClient({ checkOnly: values.check });
  },
  putBatch: putBatchCommand,
  auth: authCommand,
  admin: adminCommand,
  leases: leaseCommand,
  activity: (api, args) => readActivity(api, { name: args.positional[0] }),
  capsule: capsuleCommand,
  copy: copyCommand,
  import: importCommand,
  importBatch: importBatchCommand,
  data: dataCommand,
  details: detailsCommand,
  discovery: discoveryCommand,
  events: eventCommand,
  guide: guideCommand,
  management: managementCommand,
  mounts: mountCommand,
  officeSession: officeSessionCommand,
  organization: organizationCommand,
  skills: skillCommand,
  structuredWrite: structuredWriteCommand,
  health: (api) => api.json("/api/health"),
  doctor: (api) => doctor(api.config),
  paths: async (api) => (await import("../storage/paths.mjs")).clientPaths(api.config),
  table: (api, args) => readTable(api, args.positional[0], { table: args.positional[1], ...args.values }),
  preview: async (api, args) => {
    const { previewOffice } = await import("../preview/office.mjs");
    return previewOffice(api, args.positional[0], args.positional[1]);
  },
  sync: (api, args) => synchronize(api, args.positional[0]),
  run: async (api, args) => {
    const { runCapsule } = await import("../runtime/run.mjs");
    return runCapsule(api, args.positional[0], args.runtimeArgs, {
      isolated: args.values.isolated, logCap: args.values["log-cap"], journalCap: args.values["journal-cap"],
    });
  },
  journalReplay: async (api, args) => {
    const { replayProductionReceipt } = await import("../runtime/productionJournal.mjs");
    return replayProductionReceipt(api, args.positional[0], args.values["journal-cap"]);
  },
  edit: editCommand,
};

export const handlerNames = Object.keys(handlers);
export async function dispatch(args, api, context) {
  if (args.mode && api && args.mode !== (api.config?.development ? "local" : "remote"))
    throw new Error("命令与客户端的运行模式不匹配");
  const extension = args.command === "scope-extension";
  if (args.scope !== undefined) {
    const definition = extension ? undefined : commandDefinition(args.command);
    if (definition) requireScopedCommand(definition);
    if (api?.scope && args.scope !== api.scope.name)
      throw Object.assign(new Error("内部命令不可切换作用域"), { code: "SCOPE_CHANGED" });
    if (!api?.scope && !definition?.offline)
      api = await createScopedClient(api.config, args.scope, api.fetcher, context?.env?.CAPSULE_SCOPE_INCARNATION);
  }
  if (extension) {
    if (!api?.scope) throw new Error("请在命令前指定 --scope 宿主 Skill 名称");
    const { executeExtension } = await import("./extensions.mjs");
    return executeExtension(api, args, context || {}, dispatch);
  }
  if (api?.scope) {
    requireScopedCommand(commandDefinition(args.command));
    if (args.command === "me" || args.command === "whoami") {
      const { principal } = await adminCommand(api.outer, args, context);
      return { principal, permissions: api.scope.permissions };
    }
  }
  const execute = () => api?.scope ? scopedDispatch(args, api, context, nativeDispatch) : nativeDispatch(args, api, context);
  if (["create", "copy"].includes(args.command) && args.values.into !== undefined)
    return createAndMount(api, args.positional.at(-1), args.values.into, execute);
  return execute();
}

async function nativeDispatch(args, api, context) {
  const reader = api;
  if (leaseWriteCommands.has(args.command)) {
    const readOnly = args.command === "office-open" && args.values.mode === "view" ||
      args.command === "edit" && (args.values["dry-run"] || args.values.prepare !== undefined);
    if (!readOnly) api = leasedApi(api, args.values.lease || api.config?.leaseToken);
    args = { ...args, values: Object.fromEntries(Object.entries(args.values).filter(([key]) => key !== "lease")) };
  }
  const result = await handlers[commandDefinition(args.command).handler](api, args, context);
  await refreshAfterWrite(reader, args, result, context?.stderr, context?.cacheUpload);
  return result;
}
