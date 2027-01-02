import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { lstat } from "node:fs/promises";
import { fingerprint } from "./content-hot.mjs";
import { ContentCache } from "./content-store.mjs";
import { seedLargeFile } from "./content-stream.mjs";

// A confirmed write lets us retain a candidate, never issue a read grant.
// No local path or token is stored. The next read must match the server's
// actual blob, even if it transformed the upload or a later write won.
export async function seedUploads(api, name, receipt, files) {
  const config = api.outer?.config ?? api.config;
  if (!config?.home || !config.serverUrl || receipt?.name !== name || !receipt.token ||
      !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(receipt.commit)) return;
  const algorithm = receipt.commit.length === 40 ? "sha1" : "sha256";
  const cache = new ContentCache(config);
  for (const item of files) {
    try {
      const identity = cache.identity(name, item.path, api.scope);
      const signal = AbortSignal.timeout(30_000);
      await cache.entry(identity, async () => {
        let bytes = item.bytes;
        if (!bytes) {
          const before = await lstat(item.file, { bigint: true });
          if (!before.isFile() || before.nlink !== 1n || fingerprint(before) !== item.signature ||
              before.size > BigInt(cache.limits.streamBytes)) return;
          const blob = await openAsBlob(item.file);
          if (fingerprint(await lstat(item.file, { bigint: true })) !== item.signature) return;
          if (blob.size > cache.hot.maxEntrySize)
            return seedLargeFile(cache, identity, blob, algorithm, signal);
          bytes = Buffer.from(await blob.arrayBuffer());
        }
        if (bytes.length > cache.limits.streamBytes) return;
        if (bytes.length > cache.limits.fileBytes)
          return seedLargeFile(cache, identity, new Blob([bytes]), algorithm, signal);
        const git = createHash(algorithm).update("blob " + bytes.length + "\0").update(bytes).digest("hex");
        await cache.publish(identity, bytes, '"' + git + '"', { signal });
      }, { signal });
    } catch (error) {
      // Local cache failures can never turn a confirmed mutation into a retry.
      (receipt.cacheWarnings ??= []).push({ name, target: item.path ?? "默认原件", code: error.code || "CACHE_SEED_FAILED",
        message: "服务端已提交，本地原件未留存。下次读取会重新核验。" });
      if (error.code !== "ENOENT") break;
    }
  }
}
