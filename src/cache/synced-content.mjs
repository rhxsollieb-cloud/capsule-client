import { createHash } from "node:crypto";
import { existsSync, openAsBlob } from "node:fs";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { databasePath } from "../storage/database.mjs";
import { regularEntry } from "../system/paths.mjs";
import { strongContentTag } from "./content-store.mjs";
import { withCacheLock } from "./lock.mjs";
import { findCachedHead } from "./metadata.mjs";
import { cacheDirectory } from "./sync.mjs";
import { originalsPath } from "./media-sync.mjs";

function originalPath(kind, name, entry) {
  if (entry !== undefined) return entry;
  if (kind === "markdown") return "README.md";
  if (kind === "code") return "SKILL.md";
  if (kind === "files" || kind === "database") return undefined;
  return name;
}

// A checkout is only a candidate. Never send its local digest or trust its recorded HEAD as proof of the bytes.
export async function syncedBlob(config, name, entry, signal) {
  if (!existsSync(databasePath(config.home))) return;
  const head = await findCachedHead(config, name);
  if (!head) return;
  const directory = cacheDirectory(config, name);
  const repository = join(directory, "repository");
  const path = originalPath(head.kind, name, entry);
  if (head.repository !== repository || !path || path.split("/").some((part) => part.toLowerCase() === ".git")) return;
  try {
    if (!(await lstat(dirname(directory))).isDirectory()) return;
    return await withCacheLock(directory + ".lock", async () => {
      if (!(await lstat(directory)).isDirectory() || !(await lstat(repository)).isDirectory()) return;
      const originals = originalsPath(directory, head.kind, head.commit);
      const info = await lstat(originals).catch((error) => { if (error.code !== "ENOENT") throw error; });
      if (info && !info.isDirectory()) return;
      const file = await regularEntry(info ? originals : repository, path);
      if ((await lstat(file)).nlink !== 1) return;
      // Node checks for changes before each underlying Blob read, including during the later download.
      return openAsBlob(file);
    }, { signal });
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
  }
}

export async function matchesSyncedBlob(blob, headers, signal) {
  const tag = headers.get("ETag");
  if (!strongContentTag(tag) || headers.get("Content-Length") !== String(blob.size)) return false;
  const hash = createHash(tag.length === 42 ? "sha1" : "sha256").update(`blob ${blob.size}\0`);
  for await (const chunk of blob.stream()) {
    signal.throwIfAborted();
    hash.update(chunk);
  }
  return tag === '"' + hash.digest("hex") + '"';
}
