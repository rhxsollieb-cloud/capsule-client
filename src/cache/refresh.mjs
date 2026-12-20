import { existsSync } from "node:fs";
import { join } from "node:path";
import { databasePath } from "../storage/database.mjs";
import { capsuleName } from "../system/paths.mjs";
import { ContentCache } from "./content-store.mjs";
import { revalidatedContent } from "./content.mjs";
import { findCachedHead } from "./metadata.mjs";
import { cacheDirectory, synchronize } from "./sync.mjs";

// Refresh from the current server state under the usual locks. The receipt may
// already have been superseded, and upload sources are not authoritative bytes.
export async function refreshExisting(api, { name, entries, retired }, warn) {
  const config = api.config;
  if (!config?.home) return;
  name = capsuleName(name);
  if (!retired && existsSync(databasePath(config.home))) {
    try {
      const head = await findCachedHead(config, name);
      if (head) {
        const repository = join(cacheDirectory(config, name), "repository");
        if (head.repository !== repository || !existsSync(repository)) throw new Error("已登记的 Git 缓存路径不一致或缺失");
        await synchronize(api, name);
      }
    } catch (error) { warn("Git", error); }
  }
  if (entries?.size === 0) return;
  const cache = new ContentCache(api.outer?.config ?? config);
  const signal = AbortSignal.timeout(30000);
  const cached = await cache.entries(name, { signal, scope: api.scope });
  for (const entry of cached) {
    if (entries && !entries.has(entry?.normalize("NFC"))) continue;
    try {
      await revalidatedContent(api, name, entry, { signal, refreshOnly: true });
    } catch (error) {
      warn(entry ?? "默认原件", error);
      if (signal.aborted || [401, 403].includes(error.status)) break;
    }
  }
}
