import { LRUCache } from "lru-cache";

// Per-client, memory-only read-through tier. Never retain credentials or a
// response. A hit still requires a matching disk file, index and server ETag.
const tiers = new WeakMap();
export function hotContent(config) {
  if (!tiers.has(config)) tiers.set(config, new LRUCache({
    max: 512, maxSize: 16 * 1024 * 1024, maxEntrySize: 4 * 1024 * 1024,
    sizeCalculation: value => value.bytes.length || 1,
  }));
  return tiers.get(config);
}
// SDK calls resolve credentials afresh but can share the verified bytes of
// one account's browsing session without keeping its connection object alive.
export function shareHotContent(config, session) {
  tiers.set(config, hotContent(session));
}
export function fingerprint(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("-");
}
