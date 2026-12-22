import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const ownerFile = ".capsule-cache-owner";
export const invalidCache = () => Object.assign(new Error("原件缓存路径或登记无效，请核对本机缓存"), { code: "CONTENT_CACHE_INVALID", status: 409 });

export function directoryStamp(path) {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw invalidCache();
  return [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join("-");
}

export function cacheFiles(root, { location, owner }) {
  if (location === null) return join(root, "files");
  try {
    if (!isAbsolute(location) || realpathSync.native(location) !== location) throw invalidCache();
    directoryStamp(location);
    const marker = join(location, ownerFile);
    const info = lstatSync(marker);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== owner.length || readFileSync(marker, "utf8") !== owner)
      throw invalidCache();
    const files = join(location, "files");
    directoryStamp(files);
    return files;
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ENODEV", "EIO", "EACCES"].includes(error.code))
      throw Object.assign(new Error("缓存磁盘不可用，请重新连接后再迁移或清理"), { code: "CACHE_OFFLINE", status: 409 });
    throw error;
  }
}
