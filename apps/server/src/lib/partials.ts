import { randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { workerData } from "node:worker_threads";
import { errnoIs, AppError } from "./errors.js";
import { logger } from "./logger.js";
import { COPY_PARTIAL, UPLOAD_PARTIAL } from "./system-files.js";

/**
 * Names this run of the server, in the main thread and its task workers alike. What is half made carries it, so what
 * an earlier run left can be told from what another thread is writing right now without going by any clock.
 */
export const RUN_ID: string = (workerData as { runId?: string } | null)?.runId ?? randomUUID().slice(0, 8);

const partialKinds = [COPY_PARTIAL, UPLOAD_PARTIAL];

/** A hidden name in `folder` for something still being written there. */
export const partialPath = (folder: string, kind: typeof COPY_PARTIAL | typeof UPLOAD_PARTIAL) => path.join(folder, `${kind}${RUN_ID}-${randomUUID()}`);

/**
 * Has `make` write a file or folder under a hidden name beside `targetPath`, and gives it its own name once it is
 * whole, so that a server stopped on the way leaves nothing that passes for finished. What fails is removed again.
 * The name must not be taken, which is asked before the work and once more after it.
 */
export async function writeWhole(targetPath: string, make: (partial: string) => Promise<void>): Promise<void> {
  await fsp.lstat(targetPath).then(
    () => {
      throw new AppError(409, "Target already exists", "TARGET_EXISTS");
    },
    (error: unknown) => {
      if (!errnoIs(error, "ENOENT")) throw error;
    }
  );
  const partial = partialPath(path.dirname(targetPath), COPY_PARTIAL);
  try {
    await make(partial);
    await renameFree(partial, targetPath);
  } catch (error) {
    await fsp.rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/** Removes what an earlier run of the server left half made in a folder. */
export async function clearPartials(folder: string): Promise<void> {
  for (const name of await fsp.readdir(folder).catch(() => [] as string[])) {
    const kind = partialKinds.find((prefix) => name.startsWith(prefix));
    if (!kind || name.startsWith(`${kind}${RUN_ID}-`)) continue;
    await fsp.rm(path.join(folder, name), { recursive: true, force: true }).catch((error: unknown) => {
      logger.warn("could not remove what was left half made", { path: path.join(folder, name), error: error instanceof Error ? error.message : String(error) });
    });
  }
}

/**
 * Renames, but never over something else. A rename takes the place of a file that is in the way without a word, and
 * a volume that does not mind the case, or a name that was free when the task started, can put one there. Only the
 * entry itself may answer to the new name, as it does when no more than its spelling changes.
 */
export async function renameFree(from: string, to: string): Promise<void> {
  const [moving, there] = await Promise.all([fsp.lstat(from), fsp.lstat(to).catch(() => null)]);
  if (there && (there.dev !== moving.dev || there.ino !== moving.ino)) throw new AppError(409, "Target already exists", "TARGET_EXISTS");
  await fsp.rename(from, to);
}
