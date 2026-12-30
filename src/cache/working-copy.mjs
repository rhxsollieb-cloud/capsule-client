import { constants } from "node:fs";
import { chmod, copyFile, link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// Never hand out the original path or hard-link the cache to an editor.
// Link only the private clone to publish a complete, exclusive destination.
export async function workingCopy(local, destination, check, signal, mode = 0o600) {
  signal?.throwIfAborted();
  const target = resolve(destination);
  const directory = await mkdtemp(join(dirname(target), ".capsule-copy-"));
  try {
    const copy = join(directory, "copy");
    if (local.bytes) await writeFile(copy, local.bytes, { flag: "wx", mode, signal });
    else {
      check();
      await copyFile(local.path, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      check();
      await chmod(copy, mode);
    }
    signal?.throwIfAborted();
    await link(copy, target);
    return { path: target, size: local.bytes?.length ?? local.size };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
