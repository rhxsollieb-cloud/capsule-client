import { constants } from "node:fs";
import { copyFile, cp, mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git } from "../system/process.mjs";
import { prepareWorkingCopy, validateCheckoutTree } from "../system/gitWorkingCopy.mjs";
import { snapshotCachedVersion } from "../cache/snapshot.mjs";
import { committedFiles, inspectOriginals, verifyBytes } from "../cache/media-sync.mjs";
import { regularEntry } from "../system/paths.mjs";
import { loadSkill, CLI_ENTRY } from "../skills/format.mjs";

async function inspectFiles(directory, root = false) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (root && entry.name === ".git") continue;
    if (entry.isSymbolicLink()) throw new Error("运行文件中包含符号链接");
    if (entry.isDirectory()) await inspectFiles(join(directory, entry.name));
    else if (!entry.isFile()) throw new Error("运行文件必须为普通文件");
  }
}

export async function prepareRun(config, synced, directory, { trackInputs = false } = {}) {
  const snapshot = join(directory, "snapshot");
  const work = join(directory, "work");
  const version = await snapshotCachedVersion(config, synced, snapshot);
  if (version.kind !== "code") throw new Error("仅 code 类别的胶囊可以运行");
  if (version.runtime?.engine !== "node" || version.runtime.entry !== CLI_ENTRY)
    throw new Error("代码cap仅支持skill固定入口node/scripts/cli.mjs，请将旧运行入口整理为skill格式");
  await prepareWorkingCopy(snapshot);
  await validateCheckoutTree(snapshot, synced.commit);
  await git(["checkout", "--detach", synced.commit], snapshot);
  if (await git(["rev-parse", "HEAD"], snapshot) !== version.commit)
    throw new Error("运行快照与缓存元数据提交不一致");
  await inspectFiles(snapshot, true);
  let inputs;
  if (version.originals) {
    const { files } = await inspectOriginals(version.originals, snapshot, version.commit);
    inputs = files;
    await mkdir(work);
    for (const [path, file] of files) {
      const target = join(work, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(await regularEntry(version.originals, path), target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      if (!await verifyBytes(target, file)) throw new Error("运行原件与已选择的提交不符");
    }
  } else {
    if (trackInputs) inputs = await committedFiles(snapshot, version.commit);
    await cp(snapshot, work, {
      mode: constants.COPYFILE_FICLONE,
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (source) => source !== join(snapshot, ".git"),
    });
  }
  const { entry, ...skill } = await loadSkill(work);
  return { entry, work, skill, ...(trackInputs && { inputs }) };
}
