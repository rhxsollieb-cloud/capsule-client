import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { contentLimits, matchesContentTag } from "../cache/content-store.mjs";
import { regularEntry } from "../system/paths.mjs";
import { readSkillContent } from "./remote.mjs";

const prefix = Buffer.from("\0capsule-media-v1 ");
const pointer = /^\0capsule-media-v1 ([0-9a-f]{64}) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([1-9]\d*)\n$/u;
const invalid = () => Object.assign(new Error("Skill 的云媒体引用或原件校验不一致"), { code: "MEDIA_REFERENCE", status: 409 });

// Read the exact version's managed entry. The Git snapshot and working copy
// keep their original bytes. Only the host's validated content cache stores media.
export function readSkillAsset(root, entry, options = {}) {
  return readAsset(root, entry, options, readSkillContent);
}

export async function readAsset(root, entry, { signal }, read) {
  signal?.throwIfAborted();
  const file = await regularEntry(root, entry);
  const limit = contentLimits.fileBytes;
  const checkSize = size => {
    if (!Number.isSafeInteger(size) || size > limit)
      throw Object.assign(new Error("附件超出 SDK 缓冲上限，请使用 get 流式读取"), { code: "CONTENT_TOO_LARGE", status: 413 });
  };
  checkSize((await stat(file)).size);
  const local = await readFile(file, { signal });
  checkSize(local.length);
  if (!local.subarray(0, prefix.length).equals(prefix)) return local;
  if (local.length > 180) throw invalid();
  const match = pointer.exec(local.toString("utf8"));
  if (!match) throw invalid();
  const [, sha, oid, size] = match;
  checkSize(Number(size));
  const { CAPSULE_SKILL_NAME: name, CAPSULE_SKILL_COMMIT: commit } = process.env;
  if (!name || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(commit || ""))
    throw new Error("云附件需要从已登录的 Capsule 客户端启动当前版本的 Skill");
  // A host extension also runs inside a scope, but its code lives outside.
  // Only the runtime that synced scoped code sets this separate identity.
  const scope = process.env.CAPSULE_SKILL_CODE_SCOPE || undefined;
  if (scope && (!process.env.CAPSULE_SCOPE_INCARNATION || scope !== process.env.CAPSULE_SKILL_SCOPE))
    throw new Error("内部代码的宿主身份缺失或不匹配，请重新启动 Skill");
  const result = await read(name, entry, { scope, signal, commit, etag: '"' + oid + '"' });
  if (result.commit !== commit)
    throw Object.assign(new Error("Skill 版本已变化，请重新启动后读取附件"), { code: "CONTENT_VERSION_CHANGED", status: 409 });
  if (result.bytes.length !== Number(size) || !matchesContentTag(result.bytes, '"' + oid + '"') ||
      createHash("sha256").update(result.bytes).digest("hex") !== sha) throw invalid();
  return result.bytes;
}
