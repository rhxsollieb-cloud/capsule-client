import { LRUCache } from "lru-cache";
import { nativeEntry } from "../work/changes.mjs";

// This cache holds decoded JSON only. The working copy is authoritative, even
// offline. A pinned revision is not sufficient authorization on its own.
export function manifestAccess(work) {
  const manifests = new LRUCache({ max: 32, maxSize: 8 * 1024 ** 2 });
  async function readJSON({ name, project, entry, revision, fresh, since, ...rest }) {
    const target = { name, project, ...rest };
    const head = await work.stat({ ...target, fresh });
    if (revision !== undefined && head.revision !== revision)
      throw Object.assign(new Error("工作版本已变化，请重读后合并"), { code: "WORK_CHANGED", status: 409 });
    const path = nativeEntry(head, entry);
    if (since === head.revision) return { ...head, unchanged: true };
    const key = JSON.stringify([head.name, head.project, path, head.revision]);
    const hit = manifests.get(key);
    if (hit) return { ...head, value: structuredClone(hit.value) };
    const result = await work.read({ ...target, entry, revision: head.revision });
    if (result.deleted) return { ...head, deleted: true };
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.bytes));
    const size = result.bytes.length + Buffer.byteLength(key);
    if (size <= manifests.maxSize) manifests.set(key, { value: structuredClone(value) }, { size });
    return { ...head, value };
  }
  function submitManifest({ manifest, attachments = [], ...target }) {
    if (!manifest || !Array.isArray(attachments) || attachments.some(a => !a?.entry || a.entry === manifest.entry))
      throw new Error("请提供独立的清单和附件路径");
    if (target.mergeKey && attachments.length) throw new Error("多文件提交不能合并");
    return work.submit({ ...target, changes: [...attachments, manifest] });
  }
  return { readJSON, submitManifest };
}
