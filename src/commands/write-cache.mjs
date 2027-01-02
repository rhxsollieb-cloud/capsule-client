import { markWorkChanged } from "../storage/work-access.mjs";
import { refreshExisting } from "../cache/refresh.mjs";
import { detailsEntry } from "../operations/content.mjs";
import { machineError } from "./output.mjs";
import { defaultOriginals } from "../../web/capsule-kinds.mjs";

const defaultEntries = new Set(Object.values(defaultOriginals));

function originals(name, paths) {
  const entries = new Set();
  for (const path of paths) {
    const entry = path?.normalize("NFC");
    entries.add(entry);
    // Default reads and explicit native filenames have separate cache keys.
    if (entry === name || defaultEntries.has(entry)) entries.add(undefined);
    if (entry?.startsWith("media/")) entries.add("data.sqlite");
  }
  return { name, entries };
}

// Only confirmed writes count, including the completed prefix of a failed batch.
// No entries filter means a whole-capsule change. An empty set means metadata only.
function* changedCapsules({ command, positional, values }, result) {
  if (!result || result.dryRun || values["dry-run"] || values.prepare !== undefined) return;
  if (command === "edit" && values.plan !== undefined) {
    for (const item of result.items) {
      if (item.status === "applied" && item.commit) yield originals(item.name, [item.entry]);
    }
    return;
  }
  if (command === "put-batch") {
    const paths = result.items.filter((item) => item.commit).map((item) => item.path);
    if (paths.length) yield originals(result.name, paths);
    return;
  }
  if (command === "import-batch") {
    for (const item of result.items) {
      if (item.commit && ["created", "stored", "mounted"].includes(item.status)) yield originals(item.name, []);
    }
    return;
  }
  if (command === "run" || command === "journal-replay") {
    for (const saved of command === "run" ? [result.logCap, result.journal] : [result]) {
      if (saved?.commit) yield originals(saved.name, ["data.sqlite"]);
    }
    return;
  }
  if (command === "delete" || command === "revert") {
    if (result.status === "succeeded") yield { name: positional[0], retired: command === "delete" };
    return;
  }
  if (!result.commit) return;
  const name = result.name ?? positional[0];
  const body = detailsEntry(result);
  switch (command) {
    case "update": yield originals(name, []); break;
    case "write-details":
    case "edit": {
      const entry = positional[1] ?? body;
      yield originals(name, entry ? [entry] : []); // A media description only changes metadata.
      break;
    }
    case "office-write": case "remove-entry": yield originals(name, [positional[1] ?? name]); break;
    case "put": yield originals(name, [positional.length === 3 ? positional[1] : body ?? name]); break;
    case "write": yield originals(name, [values.body === undefined ? "data.sqlite" : values.entry ?? body ?? name]); break;
    case "table-write": yield originals(name, ["data.sqlite"]); break;
    case "rename":
      yield { name: result.previousName, retired: true };
      yield { name };
      break;
    // A new import only has unbound local candidates. They will be checked
    // on first use, without a second network request per archived file.
    case "import": yield originals(name, []); break;
    case "convert-skill": case "create": case "copy": yield { name }; break;
  }
}

export async function refreshAfterWrite(api, args, result, stderr, cacheUpload = true) {
  if (!api?.config?.home) return;
  const warnings = [];
  const warn = (name, target, error) => {
    const diagnostic = machineError(error, api.config).error;
    warnings.push({ name, target, code: diagnostic.code, message: diagnostic.message.slice(0, 500) });
  };
  try {
    for (const change of changedCapsules(args, result)) {
      try { await markWorkChanged(api, change); }
      catch (error) { warn(change.name, "工作版本", error); }
      // Never refill a sensitive upload through a pre-existing checkout or
      // original. Readers still use the normal online revalidation rules.
      if (args.command === "put" && !cacheUpload) continue;
      try {
        await refreshExisting(api, change, (target, error) => warn(change.name, target, error));
      } catch (error) { warn(change.name, "本地缓存", error); }
    }
  } catch (error) { warn(args.command, "写入回执", error); }
  if (warnings.length) {
    result.cacheWarnings = [...(result.cacheWarnings ?? []), ...warnings];
    for (const { name, target, message } of warnings)
      stderr?.write(`服务端已提交，请勿重复写入。未刷新 ${name} 的 ${target} 缓存：${message}\n`);
  }
}
