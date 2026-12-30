import { posix } from "node:path";
import { capsuleName } from "../system/paths.mjs";
import { listMounts, mountCapsule, virtualPath } from "./mounts.mjs";

async function checkParent(api, parent) {
  if (parent === "/") return;
  // A visible capsule can have several paths or no path at all.
  const parentName = posix.basename(parent);
  let record;
  try {
    await listMounts(api, { path: parent, limit: 1 });
    record = await api.json(api.path(parentName));
  } catch (error) {
    error.message = `未创建下级，无法核对父路径「${parent}」。${error.message}`;
    throw error;
  }
  if (record?.name !== parentName)
    throw Object.assign(new Error("父胶囊查询回执无效，未创建下级"), { status: 502, code: "INVALID_RESPONSE" });
  if (record.permissions?.edit === false)
    throw Object.assign(new Error("目标父胶囊不可编辑，未创建下级"), { status: 403, code: "FORBIDDEN" });
}

export async function createAndMount(api, requestedName, into, create) {
  const name = capsuleName(requestedName);
  const parent = virtualPath(into);
  const path = posix.join(parent, name);
  if (Buffer.byteLength(path) > 8192)
    throw Object.assign(new Error("目标虚拟路径超过 8192 字节，未创建下级"), { status: 413, code: "MOUNT_LIMIT" });
  await checkParent(api, parent);

  // Only a confirmed new capsule may be mounted. A conflict must never
  // attach an existing capsule that happens to have the requested name.
  const saved = await create();
  if (saved?.name !== name || [saved.token, saved.commit].some(value => typeof value !== "string" || !value))
    throw Object.assign(new Error("创建回执无效，未执行挂载。请用 stat 核对名称及原事件，勿重复创建"), {
      code: "INVALID_RESPONSE", status: 502, uncertain: true, eventId: saved?.eventId,
    });
  try {
    await mountCapsule(api, { name, path });
    return { ...saved, path };
  } catch (error) {
    const unknown = error.uncertain || error.unknownResult || !error.status || error.status >= 500;
    if (unknown) error.unknownResult = true;
    error.result = { ...saved, targetPath: path, status: unknown ? "mount-unknown" : "mount-failed" };
    error.message = `「${name}」已创建，挂载${unknown ? "结果未知" : "失败"}。请先用 where 核对路径，确认缺失后只补 mount，勿重复创建。${error.message}`;
    throw error;
  }
}
