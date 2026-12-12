import { posix } from "node:path";
import { positionMount, virtualPath } from "../operations/mounts.mjs";
import { capsuleName } from "../system/paths.mjs";
import { readJsonInput } from "./input.mjs";
import { applyRename, applyRenamePreview, previewRename } from "../operations/rename.mjs";

async function renameInput(api, [source, target], values) {
  const name = capsuleName(target);
  const input = { name, token: values.token, mountsToken: values["mounts-token"] };
  if (!source.startsWith("/")) return { ...input, sourceName: capsuleName(source) };
  const path = virtualPath(source, { root: false });
  const sourceName = posix.basename(path);
  if (values.into !== undefined) return { ...input, sourceName, path, into: virtualPath(values.into) };
  const position = await positionMount(api, path);
  if (position?.path !== path || !Array.isArray(position.items) || !position.items.some((item) => item?.path === path && item.name === sourceName))
    throw Object.assign(new Error("位置查询返回无效结果，无法核对重命名源"), { status: 502, code: "INVALID_RESPONSE" });
  return { ...input, sourceName };
}

export async function renameCommand(api, positional, values, context) {
  if (values.plan !== undefined)
    return applyRenamePreview(api, await readJsonInput(values.plan, { ...context, maxBytes: 16 * 1024 * 1024 }));
  const input = await renameInput(api, positional, values);
  return values["dry-run"] ? previewRename(api, input) : applyRename(api, input);
}
