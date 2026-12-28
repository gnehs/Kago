import { createWriteStream } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { PassThrough, Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { rows } from "../db/db.js";
import { ConvertStopped } from "../lib/convert.js";
import { AppError, errnoIs, fileSystemRefusal } from "../lib/errors.js";
import { fileRefSchema } from "../lib/file-ref.js";
import { nfc, safeRelativeZipPath, sameName, sameNameIgnoringCase } from "../lib/filename.js";
import { id } from "../lib/ids.js";
import { logger } from "../lib/logger.js";
import { bytesToCarry, collectPathStats, copyTree, countEntries, freeName, limiter, mergeTree, movePath, nearestFolder, recoverRemoteReplaced, recoverReplaced, removeTree, replacePath, StoredNames, swapIn, swapInRemote, treeConcurrency, treeLimiter, assertTargetOutsideSource, type Clash, type FileHooks, type FolderEntry, type PathStats } from "../lib/tree-ops.js";
import { isZipDirectory, isZipSymlink, openZipArchive, zipEntryName } from "../lib/zip-archive.js";
import { openEncryptedZipEntry, readZipCipherHead, zipCipherOf, zipPasswordFits, ZipPasswordError, type ZipCipher } from "../lib/zip-crypto.js";
import { SecretBox } from "../lib/secret-box.js";
import { topLevelNames, zipStream, type ZipEntry, type ZipOptions } from "../lib/zip-stream.js";
import { RcloneError, RcloneJobStopped, refusedForPermission, remoteFailure, type RcloneItem, type RcloneStats } from "../storage/rclone-client.js";
import { classifyRclone, failureOf, RunFailure, trimDetail } from "../lib/failure.js";
import { runRclone } from "../storage/rclone-daemon.js";
import { clearPartials, writeWhole } from "../lib/partials.js";
import { isReservedName, isSystemFile, KAGO_PREFIX, REPLACE_PARTIAL } from "../lib/system-files.js";
import { isRemote, joinFs, transferProgress } from "../storage/remote-storage.js";
import type { TransferConflict } from "@kago/contract";
import type { EventPublisher } from "../ws/events.js";
import type { FileTag } from "../lib/file-tags.js";
import { ArchivePasswordService } from "./archive-password.service.js";
import type { AuditInput, AuditService } from "./audit.service.js";
import { convertInputSchema, convertJobOptionsSchema, ConvertService, remuxInputSchema, type ConvertInput, type ConvertJobRun, type RemuxInputSpec } from "./convert.service.js";
import { liesWithin, sharesAreFixed, type PathService, type SafePath } from "./path.service.js";
import type { PermissionService } from "./permission.service.js";
import type { PreferenceService } from "./preference.service.js";
import { FolderNames, type SourcedZipEntry, type StorageService } from "./storage.service.js";
import { SyncReport } from "./sync-report.js";
import { taskChanges, taskKinds } from "./task-kinds.js";
import { TaskCancelledError, TaskProgress } from "./task-progress.js";
import { TaskQueue } from "./task-queue.js";
import { TrashService, type RestorableTrashItem } from "./trash.service.js";
import type { Actor, FileTask, Root } from "./types.js";

const maxExtractEntries = 10_000;
const maxExtractBytes = 1024 * 1024 * 1024 * 2;
/** How many files rclone carries at a time. */
const transferConcurrency = 8;
/** A replacement begun before this was loaded belongs to a run that stopped; see `recoverReplaced`. */
const LOADED_AT = Date.now();
/** How long what has been copied or moved may wait to be written to the audit log together with what follows it. */
const AUDIT_EVERY_MS = 500;

/**
 * What a `copy` or `move` does with a source whose name the destination already has. `keep` puts it beside the one
 * there under a name of its own. A folder landing on a folder may be merged into it instead, and the word after
 * `merge_` is what then happens to a file the folder there already has.
 */
const conflictActions = ["skip", "replace", "keep", "merge_skip", "merge_replace", "merge_keep"] as const;
type ConflictAction = (typeof conflictActions)[number];
type Conflicts = Record<string, ConflictAction>;

export const transferCheckSchema = z.object({
  sources: z.array(fileRefSchema).min(1),
  destination: fileRefSchema
});

export const taskInputSchema = z.object({
  type: z.enum([
    "copy",
    "move",
    "delete_to_trash",
    "delete",
    "restore_trash",
    "empty_trash",
    "compress",
    "extract"
  ]),
  sources: z.array(fileRefSchema).default([]),
  destination: fileRefSchema.optional(),
  options: z.object({
    /** How hard a `compress` task squeezes, and what it locks the archive with. */
    level: z.enum(["store", "fast", "normal", "best"]).optional(),
    encryption: z.enum(["aes256", "zipcrypto"]).optional(),
    /** What a `compress` task locks the archive with, or what an `extract` task tries before the saved ones. */
    password: z.string().min(1).max(1024).optional(),
    /** Whether an `extract` task keeps the password among the saved ones once it has opened the archive. */
    remember: z.boolean().optional(),
    /** What a `copy` or `move` does where the destination already has a source's name: an action for each such name, in NFC. Without one the task stops there. */
    conflicts: z.record(z.string(), z.enum(conflictActions)).optional()
  }).optional()
});

const zipLevels = { store: 0, fast: 1, normal: 6, best: 9 } as const;
type CompressOptions = { level?: keyof typeof zipLevels; encryption?: "aes256" | "zipcrypto"; password?: string };
type ExtractOptions = { password?: string; remember?: boolean };
/** How many locked entries a password is checked against before anything is written. */
const maxPasswordProbes = 16;

/** One end of a sync: a folder of a location. */
export const syncEndpointSchema = z.object({ kind: z.literal("location"), ...fileRefSchema.shape });

export const syncOptionsSchema = z.object({
  /** `mirror` also removes from the destination what the source no longer has. */
  mode: z.enum(["copy", "mirror"]).default("copy"),
  dryRun: z.boolean().default(false)
});

export type SyncEndpoint = z.infer<typeof syncEndpointSchema>;
export type SyncSpec = { jobId?: string; name: string; source: SyncEndpoint; destination: SyncEndpoint; options: z.infer<typeof syncOptionsSchema> };

/** A service that owns the saved jobs some tasks are runs of, and runs such a task's job again in its place. */
type JobRetry = { retryRun(actor: Actor, task: FileTask): Promise<FileTask | null> };

export class TaskService {
  private secretBox: SecretBox | null = null;
  readonly archivePasswords: ArchivePasswordService;
  readonly convert: ConvertService;
  readonly trash: TrashService;
  readonly queue: TaskQueue;

  constructor(
    private readonly db: Db,
    private readonly paths: PathService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly events: EventPublisher,
    private readonly appDataDir: string,
    private readonly storage: StorageService,
    private readonly preferences: PreferenceService
  ) {
    this.queue = new TaskQueue(db, audit, events);
    this.archivePasswords = new ArchivePasswordService(db, () => this.secrets());
    this.trash = new TrashService(db, paths, permissions, audit, storage, appDataDir, events);
    this.convert = new ConvertService(db, paths, permissions, audit, storage, appDataDir, (actor, safe, taskId) => this.trashNow(actor, safe, taskId));
  }

  async create(actor: Actor, input: z.infer<typeof taskInputSchema>): Promise<FileTask> {
    if (input.sources.length === 0) {
      throw new AppError(400, "Sources required", "SOURCES_REQUIRED");
    }

    const { sources } = input;
    const { level, password, encryption, remember, conflicts } = input.options ?? {};
    // The task row is shown to its owner and kept for a week, so the password only ever sits in it sealed.
    const sealed = password ? this.secrets().seal(password) : undefined;
    const archiveOptions: CompressOptions | ExtractOptions =
      input.type === "compress"
        ? { level, ...(sealed ? { encryption: encryption ?? "aes256", password: sealed } : {}) }
        : sealed ? { password: sealed, remember } : {};
    const destination = input.destination
      ? JSON.stringify({ ...input.destination, options: input.type === "compress" || input.type === "extract" ? archiveOptions : (input.type === "copy" || input.type === "move") && conflicts ? { conflicts } : {} })
      : null;

    await this.assertTaskPermissions(actor, input);

    const task = this.queue.add(actor, input.type, sources, destination, {});
    this.audit.write({ actorType: "user", actorId: actor.id, action: "create_task", target: withoutPassword(input), result: "success" });
    return task;
  }

  private secrets(): SecretBox {
    this.secretBox ??= new SecretBox(this.appDataDir);
    return this.secretBox;
  }

  /** Queues one run of a sync. Syncs are not asked for like other tasks: a saved job is their only way in. */
  async createSync(actor: Actor, spec: SyncSpec, scheduled = false): Promise<FileTask> {
    await this.assertSync(actor, spec);
    const task = this.queue.add(actor, "sync", [{ rootSlug: spec.source.rootSlug, path: spec.source.path }], JSON.stringify({ sync: spec }), { scheduled });
    this.audit.write({ actorType: "user", actorId: actor.id, action: "create_task", target: { type: "sync", jobId: spec.jobId, scheduled }, result: "success" });
    return task;
  }

  /** Queues a conversion of the given files, or with `job` one run of a saved job over its input folder. */
  async createConvert(actor: Actor, input: ConvertInput, job?: ConvertJobRun, scheduled = false): Promise<FileTask> {
    if (job) await this.convert.assertJob(actor, { input: job.input, destination: input.destination, options: job.options });
    else await this.convert.assertConvert(actor, input);
    const task = this.queue.add(actor, "convert", input.sources, JSON.stringify({ ...input.destination, convert: input.spec, ...(job ? { job } : {}) }), scheduled ? { scheduled } : {});
    this.audit.write({ actorType: "user", actorId: actor.id, action: "create_task", target: { type: "convert", format: input.spec.format, count: input.sources.length, jobId: job?.id, scheduled }, result: "success" });
    return task;
  }

  /** Queues the packing of a video's tracks into a Matroska file beside it. */
  async createRemux(actor: Actor, input: RemuxInputSpec): Promise<FileTask> {
    await this.convert.assertRemux(actor, input);
    const task = this.queue.add(actor, "remux", [input.source], JSON.stringify({ rootSlug: input.source.rootSlug, path: path.posix.dirname(input.source.path), remux: input }), {});
    this.audit.write({ actorType: "user", actorId: actor.id, action: "create_task", target: { type: "remux", source: input.source, name: input.name }, result: "success" });
    return task;
  }

  /** Checks again what a conversion was allowed when it was first asked for. */
  async assertMediaTask(actor: Actor, task: FileTask): Promise<void> {
    const { convert: spec, job, remux, ...destination } = JSON.parse(task.destination ?? "{}") as { rootSlug: string; path: string; convert?: unknown; job?: ConvertJobRun; remux?: unknown };
    if (task.type === "remux") return this.convert.assertRemux(actor, remuxInputSchema.parse(remux));
    if (job) await this.convert.assertJob(actor, { input: job.input, destination, options: convertJobOptionsSchema.parse(job.options) });
    else await this.convert.assertConvert(actor, convertInputSchema.parse({ sources: JSON.parse(task.sources_json), destination, spec }));
  }

  /**
   * Queues the removal for good of everything the actor can see in the trash. It is a task like any other removal:
   * a trash that holds many files takes minutes to empty, which a request would spend without a word.
   */
  async emptyTrash(actor: Actor): Promise<FileTask> {
    return this.create(actor, { type: "empty_trash", sources: this.trash.visibleIds(actor).map((trashItemId) => ({ rootSlug: "trash", path: trashItemId })) });
  }

  /** Removes for good the items of the trash a task names. One that has gone since, or is not the actor's, is passed over. */
  async runEmptyTrash(task: FileTask, actor: Actor, progress: TaskProgress): Promise<void> {
    const sources = JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>;
    const operations = [];
    let total = 0;
    const found = progress.counter();
    for (const source of sources) {
      const target = await this.trash.emptiable(actor, source.path);
      if (!target) continue;
      const entries = target.local ? await countEntries(target.local, found) : 1;
      total += entries;
      operations.push({ target, entries });
    }
    progress.totals(total, 0);
    for (const { target, entries } of operations) {
      progress.show(target.item.original_path);
      let counted = 0;
      await this.trash.discard(target, () => {
        progress.files(1);
        counted += 1;
      });
      progress.files(entries - counted);
    }
    // One item is named, so that the log says which file was removed for good; many are only counted.
    const [only] = operations.length === 1 ? operations : [];
    this.audit.write({
      actorType: "user",
      actorId: actor.id,
      action: "trash_empty",
      ...(only ? { rootId: only.target.item.original_root_id, path: only.target.item.original_path } : {}),
      target: { count: operations.length },
      result: "success"
    });
  }

  /**
   * Queues the task again as it was. A run of a saved job is run again through its job instead, which keeps its runs:
   * `jobs` are the services that may own it, asked in turn.
   */
  async retry(actor: Actor, taskId: string, jobs: JobRetry[]): Promise<FileTask> {
    const task = this.queue.getForActor(actor, taskId);
    if (!["failed", "cancelled", "interrupted"].includes(task.status)) {
      throw new AppError(409, "Only failed, cancelled, or interrupted tasks can be retried", "TASK_RETRY_NOT_ALLOWED");
    }
    for (const job of jobs) {
      const again = await job.retryRun(actor, task);
      if (again) return again;
    }
    const asked = await taskKinds[task.type].recheck(this, task, actor);
    const again = this.queue.clone(actor, task);
    if (asked) this.audit.write({ actorType: "user", actorId: actor.id, action: "create_task", target: asked, result: "success" });
    this.audit.write({ actorType: "user", actorId: actor.id, action: "task_retry", target: { taskId, retryTaskId: again.id }, result: "success" });
    return again;
  }

  /** Checks again what a task asked for through `create` was allowed, and gives what `create` logged of it. */
  async assertInputTask(actor: Actor, task: FileTask): Promise<z.infer<typeof taskInputSchema>> {
    const input = this.taskInputFromTask(task);
    await this.assertTaskPermissions(actor, input);
    return withoutPassword(input);
  }

  async createRestoreTrash(actor: Actor, trashItemId: string): Promise<FileTask> {
    return this.create(actor, {
      type: "restore_trash",
      sources: [{ rootSlug: "trash", path: trashItemId }]
    });
  }

  async runTask(task: FileTask, actor: Actor): Promise<void> {
    const progress = new TaskProgress(this.db, this.events, task);
    try {
      this.audit.write({
        actorType: "user",
        actorId: actor.id,
        action: "task_start",
        target: { taskId: task.id, type: task.type },
        result: "success"
      });
      await taskKinds[task.type].run(this, task, actor, progress);
      // What it had told is written while the row still takes it, before the task ends.
      progress.flush();
      this.queue.transition(task.id, "done");
      for (const change of taskChanges(this.db, task)) this.events.publish(change);
    } catch (error) {
      progress.flush();
      if (error instanceof TaskCancelledError || error instanceof RcloneJobStopped || error instanceof ConvertStopped) return;
      // Before the task is told to have failed, so that whoever hears of it finds the reason there.
      if ((task.type === "convert" || task.type === "sync") && !(error instanceof AppError && error.code === "CONVERT_PARTLY_FAILED")) {
        const { code, detail } = failureOf(error);
        this.db.prepare("INSERT OR REPLACE INTO task_failures (task_id, code, detail) VALUES (?, ?, ?)").run(task.id, code, detail);
      }
      if (!this.queue.transition(task.id, "fail", taskFailureMessage(error))) {
        this.db.prepare("DELETE FROM task_failures WHERE task_id = ?").run(task.id);
        return;
      }
      this.audit.write({
        actorType: "user",
        actorId: actor.id,
        action: "task_failed",
        target: { taskId: task.id, type: task.type },
        result: "failure"
      });
    } finally {
      this.queue.transition(task.id, "settle");
      this.db.prepare("UPDATE tasks SET pace_fps = NULL, pace_height = NULL WHERE id = ? AND pace_fps IS NOT NULL").run(task.id);
    }
  }

  /**
   * Removes what tasks an earlier run cut short left half made where they were writing, which is hidden and may be
   * large. Deeper in a folder that was merged into, it goes the next time something is written there.
   */
  async clearInterrupted(): Promise<void> {
    await this.trash.clearPartials();
    const left = rows<{ type: string; destination: string }>(
      this.db
        .prepare("SELECT DISTINCT type, destination FROM tasks WHERE status = 'interrupted' AND type IN ('copy', 'move', 'compress', 'extract') AND destination IS NOT NULL ORDER BY finished_at DESC LIMIT 200")
        .all()
    );
    for (const { type, destination } of left) {
      const at = JSON.parse(destination) as { rootSlug: string; path: string };
      const folder = await this.paths.resolveExisting(at.rootSlug, type === "compress" ? path.posix.dirname(at.path) : at.path).catch(() => null);
      if (folder && !isRemote(folder.root) && !folder.root.readonly) await clearPartials(folder.absolutePath);
    }
  }

  /** What is in a folder, once any replacement cut short in it has been put right. */
  private async entries(folder: SafePath): Promise<FolderNames> {
    let found: FolderEntry[];
    if (isRemote(folder.root)) {
      const listed = await this.storage.remote.list(folder.root, folder.logicalPath);
      // Each listing is a round trip, so the folder is listed again only when a replacement had to be put right.
      found = (await recoverRemoteReplaced(this.storage.remote, folder, listed, LOADED_AT)) ? await this.storage.entries(folder) : listed;
    } else {
      await clearPartials(folder.absolutePath);
      await recoverReplaced(folder.absolutePath, LOADED_AT);
      found = await this.storage.entries(folder);
    }
    return new FolderNames(found);
  }

  /** Whether the entry `name` of a folder is the source itself: on disk told by what it is, since two locations may show the one folder. */
  private async isItself(source: SafePath, folder: SafePath, name: string): Promise<boolean> {
    if (isRemote(source.root) || isRemote(folder.root)) {
      if (source.root.id !== folder.root.id) return false;
      const there = path.posix.join(folder.logicalPath, name);
      // An entry found under another case is on a volume that does not mind it.
      return sameName(name, this.storage.name(source)) ? source.logicalPath === there : sameNameIgnoringCase(source.logicalPath, there);
    }
    const [one, other] = await Promise.all([fsp.lstat(source.absolutePath), fsp.lstat(path.join(folder.absolutePath, name))]);
    return one.dev === other.dev && one.ino === other.ino;
  }

  /** Whether the source lies inside the entry `name` of a folder, which then cannot make way for it. */
  private async holdsSource(source: SafePath, folder: SafePath, name: string): Promise<boolean> {
    if (isRemote(source.root) || isRemote(folder.root)) return source.root.id === folder.root.id && source.logicalPath.startsWith(`${path.posix.join(folder.logicalPath, name)}/`);
    return liesWithin(path.dirname(source.absolutePath), path.join(folder.absolutePath, name));
  }

  /**
   * Which of the sources would land on a name the destination already has, for whoever is about to copy or move
   * them to ask what is to be done, with what tells the two apart. `same` is a source found where it already is.
   */
  async transferConflicts(actor: Actor, input: z.infer<typeof transferCheckSchema>): Promise<{ conflicts: TransferConflict[] }> {
    const dest = await this.paths.resolveExisting(input.destination.rootSlug, input.destination.path);
    this.permissions.require(actor, "edit", dest.root, dest.logicalPath);
    const there = await this.entries(dest);
    const conflicts: TransferConflict[] = [];
    for (const ref of input.sources) {
      const source = await this.paths.resolveExisting(ref.rootSlug, ref.path);
      this.permissions.require(actor, "view", source.root, source.logicalPath);
      const name = this.storage.name(source);
      const occupant = await this.storage.occupant(dest, name, there);
      if (!occupant) continue;
      const coming = await this.storage.stat(source);
      const held = isRemote(dest.root) ? await this.storage.remote.stat(dest.root, path.posix.join(dest.logicalPath, occupant.name)) : await fsp.lstat(path.join(dest.absolutePath, occupant.name));
      conflicts.push({
        rootSlug: ref.rootSlug,
        path: ref.path,
        name: nfc(name),
        kind: coming.isDirectory() ? "folder" : "file",
        size: coming.isDirectory() ? 0 : coming.size,
        mtime: coming.mtimeMs,
        existing: { kind: occupant.directory ? "folder" : "file", size: occupant.directory ? 0 : (held?.size ?? 0), mtime: held?.mtimeMs ?? 0 },
        same: await this.isItself(source, dest, occupant.name)
      });
    }
    return { conflicts };
  }

  /** How a source lands in a folder that may already have its name, going by what was chosen for that name. */
  private async landing(source: SafePath, directory: boolean, dest: SafePath, there: FolderNames, conflicts: Conflicts, move: boolean): Promise<Landing> {
    const name = this.storage.name(source);
    const occupant = await this.storage.occupant(dest, name, there);
    if (!occupant) return { mode: "new", name, directory };
    const action = conflicts[nfc(name)];
    if (!action) throw new AppError(409, "Target already exists", "TARGET_EXISTS");
    // Onto itself there is nothing to carry, unless a second one is wanted beside it.
    if (await this.isItself(source, dest, occupant.name)) return { mode: action === "keep" && !move ? "keep" : "skip", name, directory };
    const merging = action.startsWith("merge_") ? (action.slice("merge_".length) as Clash) : null;
    // Only a folder goes into a folder; anything else that was to be merged is treated like a file inside one.
    const mergeable = directory && occupant.directory;
    const clash = merging && !mergeable ? merging : merging ? null : (action as Clash);
    if (clash === "skip" || clash === "keep") return { mode: clash, name, directory };
    if (occupant.directory && (await this.holdsSource(source, dest, occupant.name))) throw new AppError(409, "Cannot replace or merge into a folder that holds the source", "TARGET_HOLDS_SOURCE");
    return merging && mergeable ? { mode: "merge", name, directory, clash: merging, occupant } : { mode: "replace", name, directory, occupant };
  }

  async runCopyLike(task: FileTask, actor: Actor, progress: TaskProgress, move: boolean): Promise<void> {
    const sources = JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>;
    const destination = JSON.parse(task.destination ?? "{}") as { rootSlug: string; path: string; options?: { conflicts?: Conflicts } };
    const conflicts = destination.options?.conflicts ?? {};
    const dest = await this.paths.resolveExisting(destination.rootSlug, destination.path);
    this.permissions.require(actor, "edit", dest.root, dest.logicalPath);
    const resolving = limiter(treeConcurrency);
    const resolved = await Promise.all(sources.map((source) => resolving(() => this.paths.resolveExisting(source.rootSlug, source.path))));
    // Anything with a remote end is carried by rclone, which reaches both sides itself.
    if (isRemote(dest.root) || resolved.some((source) => isRemote(source.root))) return this.runTransfer(progress, actor, resolved, dest, move, conflicts);

    const operations: Array<{ safeSource: SafePath; landing: Landing; bytes: number; files: number }> = [];
    const targetPaths = new Set<string>();
    // Read once for all of them: what is there already.
    const there = await this.entries(dest);
    let totalBytes = 0;
    let totalFiles = 0;
    const found = progress.counter();
    for (const safeSource of resolved) {
      this.permissions.require(actor, move ? "edit" : "view", safeSource.root, safeSource.logicalPath);
      // A location's top holds its trash, which is nobody's to carry elsewhere.
      if (move) this.assertNotFixed(safeSource);
      else if (safeSource.logicalPath === "/") throw new AppError(400, "Invalid path", "INVALID_PATH");
      this.assertNotFixed(dest, this.storage.name(safeSource));
      // A move is a rename wherever one is to be had, and what is renamed is one thing however much it holds: only
      // what turns out to need copying is added up, when it does. A copy reads everything, and is added up here.
      const stats = move ? { files: 1, bytes: 0 } : await collectPathStats(safeSource.absolutePath, found);
      // A folder with no file in it still counts as one thing to carry.
      const files = Math.max(stats.files, 1);
      totalBytes += stats.bytes;
      totalFiles += files;
      const target = path.join(dest.absolutePath, path.basename(safeSource.absolutePath));
      await assertTargetOutsideSource(safeSource.absolutePath, target);
      // Existing names are carried over as they are, so sources that only differ in normalisation still collide.
      if (targetPaths.has(nfc(target))) throw new AppError(409, "Multiple sources resolve to the same target", "TARGET_COLLISION");
      targetPaths.add(nfc(target));
      const landing = await this.landing(safeSource, (await fsp.lstat(safeSource.absolutePath)).isDirectory(), dest, there, conflicts, move);
      operations.push({ safeSource, landing, bytes: stats.bytes, files });
    }
    nameKept(operations.map((operation) => operation.landing), there);
    progress.totals(totalFiles, totalBytes);

    const stored = new StoredNames(LOADED_AT);
    // The first thing a move cannot rename tells that the rest of it is to be copied too, and all of that is added
    // up then, in one go: each thing still to be moved stops standing for one and counts for the files it holds.
    let addedUp = !move;
    const addUpFrom = async (first: number) => {
      if (addedUp) return;
      addedUp = true;
      const found = progress.counter();
      for (const operation of operations.slice(first)) {
        const stats = await collectPathStats(operation.safeSource.absolutePath, found);
        const files = Math.max(stats.files, 1);
        totalFiles += files - operation.files;
        totalBytes += stats.bytes - operation.bytes;
        operation.files = files;
        operation.bytes = stats.bytes;
      }
      progress.totals(totalFiles, totalBytes);
    };
    // Asked for all at once. What a move has renamed by then is gone from its folder, and is not missed.
    let tags: Promise<FileTag[][]> | undefined;
    const tagsOf = (index: number) => async () => (await (tags ??= this.storage.tags(operations.map((operation) => operation.safeSource))))[index] ?? [];
    // Written down twice a second and at the end, however it ends: each write waits for the disk that holds the database.
    const carried: AuditInput[] = [];
    let writtenAt = Date.now();
    const writeCarried = () => {
      writtenAt = Date.now();
      this.audit.writeAll(carried.splice(0));
    };
    const carry = async (index: number, operation: (typeof operations)[number]) => {
      const { safeSource, landing } = operation;
      progress.show(safeSource.logicalPath);
      let countedFiles = 0;
      let countedBytes = 0;
      const beforeCopy = () => addUpFrom(index);
      const onFile: FileHooks = {
        started: (from) => progress.showWithin(safeSource, from),
        done: () => {
          countedFiles += 1;
          progress.quiet.files(1);
        }
      };
      const onBytes = (processedBytes: number) => {
        countedBytes += processedBytes;
        progress.bytes(processedBytes);
      };
      if (landing.mode !== "skip") {
        const target = path.join(dest.absolutePath, landing.name);
        const occupant = landing.occupant ? path.join(dest.absolutePath, landing.occupant.name) : target;
        if (landing.mode === "merge") await mergeTree(safeSource.absolutePath, occupant, landing.clash ?? "keep", move, stored, onBytes, onFile, beforeCopy);
        else if (landing.mode === "replace") await replacePath(safeSource.absolutePath, occupant, target, move, onBytes, onFile, beforeCopy, tagsOf(index));
        else if (move) await movePath(safeSource.absolutePath, target, onBytes, onFile, beforeCopy, tagsOf(index));
        else await copyTree(safeSource.absolutePath, target, onBytes, onFile, tagsOf(index));
        if (move) this.preferences.moved(safeSource.root.id, safeSource.logicalPath, dest.root.id, path.posix.join(dest.logicalPath, landing.name));
        carried.push({
          actorType: "user",
          actorId: actor.id,
          action: move ? "move" : "copy",
          rootId: safeSource.root.id,
          path: safeSource.logicalPath,
          target: { rootSlug: destination.rootSlug, path: path.posix.join(destination.path, landing.name) },
          result: "success"
        });
        if (Date.now() - writtenAt >= AUDIT_EVERY_MS) writeCarried();
      }
      // Whatever was not counted on the way: a folder renamed into place, the one an empty folder stands for, what was skipped.
      progress.bytes(operation.bytes - countedBytes);
      progress.files(operation.files - countedFiles);
    };
    // Files copied to names of their own have nothing to do with each other and go several at a time. A folder does
    // so within itself, and what is moved, or lands on something, waits for its turn.
    const limit = await treeLimiter(dest.absolutePath, ...new Set(resolved.map((source) => path.dirname(source.absolutePath))));
    const beside: Array<Promise<void>> = [];
    let failure: { error: unknown } | undefined;
    const together = async () => {
      await Promise.all(beside.splice(0));
      if (failure) throw failure.error;
    };
    try {
      for (const [index, operation] of operations.entries()) {
        const { mode, directory } = operation.landing;
        if (!move && !directory && (mode === "new" || mode === "keep")) {
          beside.push(
            limit(async () => {
              if (!failure) await carry(index, operation);
            }).catch((error: unknown) => {
              failure ??= { error };
            })
          );
          continue;
        }
        await together();
        await carry(index, operation);
      }
      await together();
    } finally {
      writeCarried();
    }
  }

  /** Copies or moves between locations of which at least one is remote. */
  private async runTransfer(progress: TaskProgress, actor: Actor, sources: SafePath[], dest: SafePath, move: boolean, conflicts: Conflicts): Promise<void> {
    /** `name` is the source's own; where it lands, and under what name, is in `landing`. */
    type Operation = { source: SafePath; directory: boolean; name: string; files: number; landing: Landing };
    const operations: Operation[] = [];
    const names = new Set<string>();
    // Listed once for all of them: what is there already.
    const there = await this.entries(dest);
    let totalBytes = 0;
    let totalFiles = 0;
    const found = progress.counter();
    for (const source of sources) {
      this.permissions.require(actor, move ? "edit" : "view", source.root, source.logicalPath);
      if (source.logicalPath === "/") throw new AppError(400, "Invalid path", "INVALID_PATH");
      if (move) this.assertNotFixed(source);
      this.assertNotFixed(dest, this.storage.name(source));
      this.assertNotIntoItself(source, dest);
      const stat = await this.storage.stat(source);
      const directory = stat.isDirectory();
      const name = this.storage.name(source);
      if (names.has(nfc(name))) throw new AppError(409, "Multiple sources resolve to the same target", "TARGET_COLLISION");
      names.add(nfc(name));
      const landing = await this.landing(source, directory, dest, there, conflicts, move);
      let size: PathStats;
      if (!isRemote(source.root)) size = await collectPathStats(source.absolutePath, found);
      else if (directory) {
        // The remote adds a folder up in one go, and says nothing until it has.
        found(0, 0);
        const measured = await this.storage.remote.size(source.root, source.logicalPath, true);
        size = { bytes: measured.bytes, files: measured.count };
        found(size.files, size.bytes);
      } else size = { bytes: stat.size, files: 1 };
      const files = Math.max(size.files, 1);
      totalBytes += size.bytes;
      totalFiles += files;
      operations.push({ source, directory, name, files, landing });
    }
    nameKept(operations.map((operation) => operation.landing), there);
    progress.totals(totalFiles, totalBytes);

    // Files out of one folder go in one run of rclone, which carries several at a time; a folder is a run of its own.
    const batches: Operation[][] = [];
    const byFolder = new Map<string, Operation[]>();
    for (const operation of operations) {
      // The list rclone is handed has one name to a line, and lands each file under the name it has.
      if (operation.directory || operation.landing.mode !== "new" || operation.landing.name !== operation.name || /[\r\n]/.test(operation.name)) {
        batches.push([operation]);
        continue;
      }
      const folder = `${operation.source.root.id}\n${path.posix.dirname(operation.source.logicalPath)}`;
      const batch = byFolder.get(folder) ?? [];
      if (batch.length === 0) {
        byFolder.set(folder, batch);
        batches.push(batch);
      }
      batch.push(operation);
    }

    const to = this.rcloneAddress(dest);
    const settle = (operation: Operation) => {
      const movedTo = path.posix.join(dest.logicalPath, operation.landing.name);
      if (move) this.preferences.moved(operation.source.root.id, operation.source.logicalPath, dest.root.id, movedTo);
      this.audit.write({
        actorType: "user",
        actorId: actor.id,
        action: move ? "move" : "copy",
        rootId: operation.source.root.id,
        path: operation.source.logicalPath,
        target: { rootSlug: dest.root.slug, path: movedTo },
        result: "success"
      });
    };
    for (const batch of batches) {
      const { source, directory, landing } = batch[0]!;
      progress.show(source.logicalPath);
      if (landing.mode === "new") await this.assertStillFree(dest, batch.map((operation) => operation.landing.name));
      // Read before anything is carried, since a move takes the source away. What is merged into keeps its own.
      const tags = landing.mode === "skip" || landing.mode === "merge" ? [] : await this.storage.tags(batch.map((operation) => operation.source));
      const from = this.rcloneAddress(source);
      const files = batch.reduce((sum, operation) => sum + operation.files, 0);
      if (landing.mode === "skip") {
        progress.files(files);
        continue;
      }
      // Where it lands: in the folder that is there when it is merged into one, under its own name otherwise.
      const name = landing.mode === "merge" ? landing.occupant!.name : landing.name;
      const landsAt = { fs: to.fs, remote: to.remote ? `${to.remote}/${name}` : name };
      const folder = path.posix.dirname(source.logicalPath);
      const onBytes = transferProgress(
        (bytes) => progress.quiet.bytes(bytes),
        // rclone names what it is carrying from where its run starts: the folder the batch is out of, or the folder
        // that is itself carried. A single file is the one thing the task already shows.
        batch.length > 1
          ? (carried) => progress.quiet.show(path.posix.join(folder, carried))
          : directory
            ? (carried) => progress.quiet.show(path.posix.join(source.logicalPath, carried))
            : undefined
      );
      let countedFiles = 0;
      const onStats = (stats: RcloneStats) => {
        onBytes(stats);
        // Never past what was found beforehand, so the count cannot overtake its total.
        const done = Math.min(stats.transfers, files);
        progress.quiet.files(done - countedFiles);
        countedFiles = Math.max(countedFiles, done);
      };
      const stopped = () => progress.stopped();
      const carrying = { _config: { Transfers: transferConcurrency } };
      // rclone leaves alone a file that looks like the one arriving, which where no times are kept is any of the same size.
      const replacing = { IgnoreTimes: true };
      const list = path.join(this.appDataDir, "temp", `transfer-${id("list")}`);
      /** The folder beside what it replaces that a replacement waits in until it is in its place, as on disk; see `replacePath`. */
      let staged: string | null = null;
      try {
        if (batch.length > 1) {
          await fsp.mkdir(path.dirname(list), { recursive: true });
          await fsp.writeFile(list, batch.map((operation) => `${operation.name}\n`).join(""), { mode: 0o600 });
          await this.storage.remote.client.runJob(
            move ? "sync/move" : "sync/copy",
            { srcFs: isRemote(source.root) ? joinFs(from.fs, path.posix.dirname(from.remote).replace(/^\.$/, "")) : from.fs, dstFs: joinFs(to.fs, to.remote), _filter: { FilesFromRaw: [list] }, ...carrying },
            onStats,
            stopped
          );
        } else {
          const occupant = landing.mode === "replace" ? landing.occupant! : null;
          const carry = async (at: { fs: string; remote: string }, moving: boolean, ontoCopy = false) => {
            if (directory) {
              const srcFs = joinFs(from.fs, from.remote);
              const dstFs = joinFs(at.fs, at.remote);
              const clash = landing.mode === "merge" ? landing.clash : "replace";
              // Listed before anything is carried, while it can still be told which files the two folders both have.
              const oneName = landing.mode === "merge" && (await this.mergesInAnyCase(dest, landing.occupant!.name));
              const key = (name: string) => (oneName ? nfc(name).toLowerCase() : name);
              const twice = clash === "keep" ? await this.sharedFiles(srcFs, dstFs, key) : null;
              await this.storage.remote.client.runJob(
                moving ? "sync/move" : "sync/copy",
                { srcFs, dstFs, createEmptySrcDirs: true, ...(moving ? { deleteEmptySrcDirs: true } : {}), _config: { ...carrying._config, ...(oneName ? { IgnoreCaseSync: true } : {}), ...(clash !== "replace" ? { IgnoreExisting: true } : landing.mode === "merge" ? replacing : {}) } },
                onStats,
                stopped
              );
              // What was left behind for having a namesake follows, each to a name of its own beside it.
              for (const file of twice?.files ?? []) {
                if (stopped()) throw new RcloneJobStopped();
                const beside = (candidate: string) => path.posix.join(path.posix.dirname(file), candidate);
                const kept = beside(freeName((candidate) => twice!.held.has(key(beside(candidate))), path.posix.basename(file), false));
                twice!.held.add(key(kept));
                await this.storage.remote.client.runJob(moving ? "operations/movefile" : "operations/copyfile", { srcFs, srcRemote: file, dstFs, dstRemote: kept }, () => undefined, stopped);
              }
              if (moving) {
                // The folders those files were holding open are empty now.
                if (twice?.files.length) await this.storage.remote.client.call("operations/rmdirs", { fs: srcFs, remote: "", leaveRoot: true }).catch(() => undefined);
                await this.storage.remote.clearMoved(from.fs, from.remote);
              }
            } else {
              await this.storage.remote.client.runJob(moving ? "operations/movefile" : "operations/copyfile", { srcFs: from.fs, srcRemote: from.remote, dstFs: at.fs, dstRemote: at.remote, ...(occupant && !ontoCopy ? { _config: replacing } : {}) }, onStats, stopped);
            }
          };
          // A file takes a file's place as it arrives, rclone letting go of the old one only once the new one is whole.
          // Anything else that is in the way has to go before its replacement can have its name, so that replacement
          // is copied whole into a folder of its own beside it first, and swapped in after. A moved source goes last:
          // what is left of it is moved onto the copy, which carries only what changed meanwhile.
          if (occupant && (directory || occupant.directory || occupant.name !== name)) {
            staged = `${REPLACE_PARTIAL}${Date.now()}-${id("temp")}`;
            await carry({ fs: to.fs, remote: path.posix.join(to.remote, staged, "new") }, false);
            await this.swapStaged(dest, staged, occupant, name, directory);
            staged = null;
            if (move) await carry(landsAt, true, true);
          } else await carry(landsAt, move);
        }
      } catch (error) {
        // A replacement that did not get into place takes its copy with it; the source is still whole. What was set
        // aside and could not go back stays in the folder it waits in, for the next run to put back.
        if (staged) {
          await this.removeTarget(dest, path.posix.join(staged, "new"), directory).catch(() => undefined);
          for (const left of [path.posix.join(to.remote, staged, "old"), path.posix.join(to.remote, staged)]) await this.storage.remote.clearMoved(to.fs, left);
        }
        // A run that stops half way has moved some of its files for good, and those are told like any other.
        if (move && batch.length > 1) {
          const left = await (isRemote(source.root) ? this.storage.remote.list(source.root, folder).then((entries) => entries.map((entry) => entry.name)) : fsp.readdir(from.fs)).catch(() => null);
          if (left) for (const operation of batch) if (!left.includes(operation.name)) settle(operation);
        }
        if (error instanceof RcloneJobStopped) {
          // Like a cancelled copy on disk, a cancelled copy to a remote takes its unfinished target with it, unless that was there before.
          if (!move) for (const operation of batch) if (!operation.landing.occupant) await this.removeTarget(dest, operation.landing.name, operation.directory).catch(() => undefined);
          throw new TaskCancelledError();
        }
        throw transferFailure(error);
      } finally {
        if (batch.length > 1) await fsp.rm(list, { force: true });
      }
      for (const [index, operation] of batch.entries()) {
        settle(operation);
        await this.storage.giveTags(dest, operation.landing.name, tags[index] ?? []);
      }
      // rclone counts no transfer for what the remote moved by itself, so the rest is counted once it is done.
      progress.files(files - countedFiles);
    }
  }

  /** Whether the names in a folder merged into are to be taken for one whatever their case. What it holds is tried first, as that is what may clash, and then what lies beside it. */
  private async mergesInAnyCase(dest: SafePath, name: string): Promise<boolean> {
    const inside = await this.paths.resolveExisting(dest.root.slug, path.posix.join(dest.logicalPath, name));
    return (await this.storage.ignoresCase(inside)) ?? (await this.storage.ignoresCase(dest)) ?? false;
  }

  /**
   * Looks again, once their turn has come, whether names that were free when the task began still are: rclone writes
   * over what has one without a word, and what a cancelled copy leaves is removed as the task's own.
   */
  private async assertStillFree(dest: SafePath, names: string[]): Promise<void> {
    const now = names.length > 1 ? new FolderNames(await this.storage.entries(dest)) : null;
    for (const name of names) {
      if (now ? await this.storage.occupant(dest, name, now) : await this.storage.holds(dest, name)) throw new AppError(409, "Target already exists", "TARGET_EXISTS");
    }
  }

  /** The files two folders both have, as rclone names them, with everything the second one holds. Names are compared by their `key`. */
  private async sharedFiles(srcFs: string, dstFs: string, key: (name: string) => string): Promise<{ files: string[]; held: Set<string> }> {
    const tree = async (fs: string) => (await this.storage.remote.client.call<{ list: RcloneItem[] }>("operations/list", { fs, remote: "", opt: { recurse: true } })).list;
    const [coming, there] = await Promise.all([tree(srcFs), tree(dstFs)]);
    const files = new Set(there.filter((item) => !item.IsDir).map((item) => key(item.Path)));
    return { files: coming.filter((item) => !item.IsDir && files.has(key(item.Path))).map((item) => item.Path), held: new Set(there.map((item) => key(item.Path))) };
  }

  /** `assertTargetOutsideSource` for locations that have no path on disk to compare. */
  private assertNotIntoItself(source: SafePath, dest: SafePath): void {
    if (this.paths.holds(source, dest)) throw new AppError(409, "Cannot copy or move a folder into itself", "TARGET_INSIDE_SOURCE");
  }

  /** Refuses to make, replace, move or remove a location's top, its trash, or one of a server's shares; with `child`, to put that name beside `safe`. */
  private assertNotFixed(safe: SafePath, child?: string): void {
    const target = child === undefined ? safe.logicalPath : path.posix.join(safe.logicalPath, child);
    if (target === "/") throw new AppError(400, "Invalid path", "INVALID_PATH");
    if (this.storage.isFixed(safe.root, target)) throw sharesAreFixed();
    if (this.paths.isTrash(safe.root, target)) throw new AppError(400, "Invalid path", "INVALID_PATH");
  }

  /** A path as rclone is told it: the remote's name and a path in it, or the server's own disk. */
  private rcloneAddress(safe: SafePath): { fs: string; remote: string } {
    if (isRemote(safe.root)) return { fs: this.storage.remote.fs(safe.root), remote: this.storage.remote.rel(safe.logicalPath) };
    return { fs: path.dirname(safe.absolutePath), remote: path.basename(safe.absolutePath) };
  }

  /** Puts the replacement copied into the folder `staging` as `new` in the place of `occupant`, as `replacePath` does on disk. */
  private async swapStaged(folder: SafePath, staging: string, occupant: FolderEntry, name: string, directory: boolean): Promise<void> {
    if (isRemote(folder.root)) return swapInRemote(this.storage.remote, folder, staging, occupant, name, directory);
    const at = (...names: string[]) => path.join(folder.absolutePath, ...names);
    await fsp.mkdir(at(staging, "old"), { recursive: true });
    await swapIn(at(staging, "new"), at(occupant.name), at(staging, "old", occupant.name), at(name));
    await fsp.rm(at(staging), { recursive: true, force: true });
  }

  private async removeTarget(folder: SafePath, name: string, directory: boolean): Promise<void> {
    if (isRemote(folder.root)) await this.storage.remote.remove(folder.root, path.posix.join(folder.logicalPath, name), directory);
    else await fsp.rm(path.join(folder.absolutePath, name), { recursive: true, force: true });
  }

  async runTrash(task: FileTask, actor: Actor, progress: TaskProgress): Promise<void> {
    const sources = JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>;
    const operations = [];
    let totalBytes = 0;
    const found = progress.counter();
    for (const source of sources) {
      const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
      this.permissions.require(actor, "edit", safe.root, safe.logicalPath);
      this.assertNotFixed(safe);
      // A folder renamed on its own disk is not read through here; the Trash adds it up afterwards, and one that is copied is counted as it goes.
      const measured = await this.trash.measure(safe, found);
      const bytes = await this.trash.carryBytes(safe, found, measured);
      totalBytes += bytes;
      operations.push({ safe, bytes, measured });
    }
    progress.totals(operations.length, totalBytes);

    for (const { safe, bytes, measured } of operations) {
      progress.show(safe.logicalPath);
      const streamed = await this.trash.place(actor, safe, task.id, measured, (processedBytes) => progress.bytes(processedBytes), {
        started: (from) => progress.showWithin(safe, from)
      });
      progress.files();
      if (!streamed) progress.bytes(bytes);
    }
  }

  /** Throws one file away in the middle of other work, the way `runTrash` does a list of them. */
  private async trashNow(actor: Actor, safe: SafePath, taskId: string): Promise<void> {
    this.permissions.require(actor, "edit", safe.root, safe.logicalPath);
    this.assertNotFixed(safe);
    await this.trash.place(actor, safe, taskId);
  }

  /** The folder something is restored into, made again, with any folder above it, when it has gone since. */
  private async restoreFolder(root: Root, logicalPath: string): Promise<SafePath> {
    try {
      return await this.paths.resolveRootById(root.id, logicalPath);
    } catch (error) {
      if (logicalPath === "/" || !(error instanceof AppError && error.code === "PATH_NOT_FOUND")) throw error;
    }
    const parent = await this.restoreFolder(root, path.posix.dirname(logicalPath));
    const name = nfc(path.posix.basename(logicalPath));
    this.assertNotFixed(parent, name);
    if (isRemote(root)) await this.storage.remote.mkdir(root, path.posix.join(parent.logicalPath, name));
    else
      await fsp.mkdir(path.join(parent.absolutePath, name)).catch((error: unknown) => {
        if (!errnoIs(error, "EEXIST")) throw error;
      });
    return this.paths.resolveRootById(root.id, path.posix.join(parent.logicalPath, name));
  }

  /**
   * The name something is restored under: its own, or, when something has taken that meanwhile, one beside it the
   * way a copy kept beside its namesake is named. Names that differ only in case count as taken, as a volume that
   * does not mind the case cannot hold both.
   */
  private async restoredName(folder: SafePath, name: string, directory: boolean): Promise<string> {
    const key = (value: string) => nfc(value).toLowerCase();
    const taken = new Set((await this.storage.names(folder)).map(key));
    return taken.has(key(name)) ? freeName((candidate) => taken.has(key(candidate)), nfc(name), directory) : name;
  }

  async runRestore(task: FileTask, actor: Actor, progress: TaskProgress): Promise<void> {
    const sources = JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>;
    let totalBytes = 0;
    const found = progress.counter();
    for (const source of sources) {
      const item = this.trash.getRestorable(actor, source.path);
      const { root } = await this.paths.resolveRootById(item.original_root_id, "/");
      if (isRemote(root)) continue;
      await assertRealPathInside(this.trash.requireDirOf(root, item.trash_path), item.trash_path);
      totalBytes += await bytesToCarry(item.trash_path, await nearestFolder(path.join(root.base_path, path.posix.dirname(item.original_path))), found);
    }
    progress.totals(sources.length, totalBytes);

    for (const source of sources) {
      const item = this.trash.getRestorable(actor, source.path);
      progress.show(item.original_path);
      const { root } = await this.paths.resolveRootById(item.original_root_id, "/");
      const folder = path.posix.dirname(item.original_path);
      const name = path.posix.basename(item.original_path);
      // Asked before any folder that has gone is made again, and once more of the folder as it is spelled now.
      this.permissions.require(actor, "edit", root, folder);
      if (isRemote(root)) {
        const trashed = this.storage.remote.isTrashItem(root, item.trash_path) ? await this.storage.remote.stat(root, item.trash_path) : null;
        if (!trashed) throw new AppError(404, "Trash item not found", "TRASH_ITEM_NOT_FOUND");
        const safe = await this.restoreFolder(root, folder);
        this.permissions.require(actor, "edit", safe.root, safe.logicalPath);
        const restoredAs = await this.restoredName(safe, name, trashed.directory);
        await this.storage.remote.move(safe.root, item.trash_path, path.posix.join(safe.logicalPath, restoredAs), trashed.directory);
        this.trash.markRestored(item.id);
        this.audit.write({ actorType: "user", actorId: actor.id, action: "restore_trash", rootId: item.original_root_id, path: item.original_path, result: "success" });
        progress.files();
        continue;
      }
      await assertRealPathInside(this.trash.requireDirOf(root, item.trash_path), item.trash_path);
      const safe = await this.restoreFolder(root, folder);
      this.permissions.require(actor, "edit", safe.root, safe.logicalPath);
      const target = path.join(safe.absolutePath, await this.restoredName(safe, name, (await fsp.lstat(item.trash_path)).isDirectory()));
      const bytes = await bytesToCarry(item.trash_path, safe.absolutePath);
      const streamed = await movePath(item.trash_path, target, (processedBytes) => progress.bytes(processedBytes));
      this.trash.markRestored(item.id);
      this.audit.write({
        actorType: "user",
        actorId: actor.id,
        action: "restore_trash",
        rootId: item.original_root_id,
        path: item.original_path,
        result: "success"
      });
      if (!streamed) progress.bytes(bytes);
      progress.files();
    }
  }

  /** Deletes for good, without the detour through the trash: for what would take long to carry there. */
  async runDelete(task: FileTask, actor: Actor, progress: TaskProgress): Promise<void> {
    const sources = JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>;
    const operations = [];
    let total = 0;
    const found = progress.counter();
    for (const source of sources) {
      const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
      this.permissions.require(actor, "edit", safe.root, safe.logicalPath);
      this.assertNotFixed(safe);
      // A remote removes a folder in one go, and counts as one. A local one is counted by what it holds, to be told of as it goes.
      const entries = isRemote(safe.root) ? 1 : await countEntries(safe.absolutePath, found);
      total += entries;
      operations.push({ safe, entries });
    }
    progress.totals(total, 0);
    for (const { safe, entries } of operations) {
      progress.show(safe.logicalPath);
      let counted = 0;
      if (isRemote(safe.root)) await this.storage.remote.remove(safe.root, safe.logicalPath, (await this.storage.stat(safe)).isDirectory());
      else
        await removeTree(safe.absolutePath, (gone) => {
          progress.showWithin(safe, gone);
          progress.files(1);
          counted += 1;
        });
      // What was counted and had gone by the time it was its turn.
      progress.files(entries - counted);
      this.audit.write({ actorType: "user", actorId: actor.id, action: "delete", rootId: safe.root.id, path: safe.logicalPath, result: "success" });
    }
  }

  async runCompress(task: FileTask, actor: Actor, progress: TaskProgress): Promise<void> {
    const destination = JSON.parse(task.destination ?? "{}") as { rootSlug: string; path: string; options?: CompressOptions };
    const { level, encryption, password } = destination.options ?? {};
    const dest = await this.paths.resolveForCreate(destination.rootSlug, destination.path);
    this.permissions.require(actor, "edit", dest.root, path.posix.dirname(dest.logicalPath));
    const folder = await this.paths.resolveExisting(destination.rootSlug, path.posix.dirname(dest.logicalPath));
    await this.storage.assertNameAvailable(folder, this.storage.name(dest));
    const sources: SafePath[] = [];
    for (const source of JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>) {
      const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
      this.permissions.require(actor, "view", safe.root, safe.logicalPath);
      sources.push(safe);
    }
    await this.writeZip(progress, actor, sources, dest, {
      level: level ? zipLevels[level] : undefined,
      encryption,
      password: password ? this.secrets().open(password) : undefined
    });
    this.audit.write({
      actorType: "user",
      actorId: actor.id,
      action: "compress",
      rootId: dest.root.id,
      path: dest.logicalPath,
      target: { taskId: task.id, sources: sources.map((safe) => ({ rootSlug: safe.root.slug, path: safe.logicalPath })), level, encryption: password ? encryption : undefined },
      result: "success"
    });
    if (password) this.forgetPassword(task.id, { ...destination, options: { level, encryption } });
  }

  /** A task that failed keeps its sealed password, so that trying it again does the same thing; one that is done has no more use for it. */
  private forgetPassword(taskId: string, destination: object): void {
    this.db.prepare("UPDATE tasks SET destination = ? WHERE id = ?").run(JSON.stringify(destination), taskId);
  }

  /** The archive is planned whole before it is written, so the task can tell how far along it is; file data stays streamed from its source. */
  private async writeZip(progress: TaskProgress, actor: Actor, sources: SafePath[], target: SafePath, options: ZipOptions): Promise<void> {
    const planned: Array<{ safe: SafePath; entries: SourcedZipEntry[] }> = [];
    let totalBytes = 0;
    const found = progress.counter();
    const names = topLevelNames(sources.map((safe) => this.storage.archiveName(safe)));
    for (const [index, safe] of sources.entries()) {
      const entries: SourcedZipEntry[] = [];
      for await (const entry of this.storage.zipEntries(safe, names[index]!)) {
        entries.push(entry);
        totalBytes += entry.size;
        found(entry.directory ? 0 : 1, entry.size);
      }
      planned.push({ safe, entries });
    }

    progress.totals(planned.length, totalBytes);
    const permissions = this.permissions;
    async function* entries(): AsyncGenerator<ZipEntry> {
      for (const { safe, entries } of planned) {
        progress.show(safe.logicalPath);
        for (const entry of entries) {
          yield {
            ...entry,
            open: async () => {
              // The archive can take a long while to write, and the rule that allowed it may be gone by now.
              permissions.require(actor, "view", safe.root, entry.logicalPath);
              progress.quiet.show(nfc(entry.logicalPath));
              const source = await entry.open();
              return Readable.from((async function* () {
                for await (const chunk of source) {
                  progress.bytes(Buffer.byteLength(chunk));
                  yield chunk;
                }
              })());
            }
          };
        }
        progress.files();
      }
    }

    const archive = Readable.from(zipStream(entries(), options));
    if (isRemote(target.root)) await this.storage.remote.write(target.root, target.logicalPath, archive, { replace: false });
    else {
      await clearPartials(path.dirname(target.absolutePath));
      await writeWhole(target.absolutePath, (partial) => pipeline(archive, createWriteStream(partial, { flags: "wx" })));
    }
  }

  async runExtract(task: FileTask, actor: Actor, progress: TaskProgress): Promise<void> {
    const sources = JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>;
    const destination = JSON.parse(task.destination ?? "{}") as { rootSlug: string; path: string; options?: ExtractOptions };
    const dest = await this.paths.resolveExisting(destination.rootSlug, destination.path);
    this.permissions.require(actor, "edit", dest.root, dest.logicalPath);
    // What was typed for this archive goes first, then whatever the person keeps for archives in general.
    const given = destination.options?.password ? this.secrets().open(destination.options.password) : undefined;
    const passwords = [...new Set([...(given === undefined ? [] : [given]), ...this.archivePasswords.reveal(actor.id)])];
    let totalFiles = 0;
    let totalBytes = 0;
    let totalEntries = 0;
    const archives: Array<{ path: string; password?: string }> = [];
    for (const source of sources) {
      const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
      this.permissions.require(actor, "view", safe.root, safe.logicalPath);
      // Remote archives are staged to disk by storage.localFile; yauzl reads the local archive by ranges.
      // A remote archive is fetched whole before it can be read, and nothing counts on the way.
      if (isRemote(safe.root)) progress.preparing();
      const archivePath = await this.storage.localFile(safe, await this.storage.stat(safe));
      const zip = await openZipArchive(archivePath).catch((error: unknown) => {
        throw mapZipArchiveError(error);
      });
      let stats: { totalFiles: number; totalBytes: number; totalEntries: number; password?: string };
      try {
        stats = await this.validateExtractEntries(zip, passwords, given !== undefined);
      } catch (error) {
        throw mapZipArchiveError(error);
      } finally {
        if (zip.isOpen) zip.close();
      }
      totalEntries += stats.totalEntries;
      if (totalEntries > maxExtractEntries) throw new AppError(413, "Zip contains too many entries", "ZIP_ENTRY_LIMIT");
      totalFiles += stats.totalFiles;
      totalBytes += stats.totalBytes;
      archives.push({ path: archivePath, password: stats.password });
    }
    progress.totals(Math.max(totalFiles, 1), totalBytes);

    const storedNames = new StoredNames(LOADED_AT);
    let remainingBytes = maxExtractBytes;
    for (const archive of archives) {
      const zip = await openZipArchive(archive.path).catch((error: unknown) => {
        throw mapZipArchiveError(error);
      });
      try {
        let entryCount = 0;
        for await (const entry of zip.eachEntry()) {
          entryCount += 1;
          if (entryCount > maxExtractEntries) throw new AppError(413, "Zip contains too many entries", "ZIP_ENTRY_LIMIT");
          // Where it will land in the location, never the name as the archive spells it, which an unsafe entry can bend.
          const landing = safeRelativeZipPath(entry.fileName);
          progress.show(landing ? path.posix.join(dest.logicalPath, ...landing.map(nfc)) : dest.logicalPath);
          if (isZipSymlink(entry)) throw new AppError(400, "Symlink zip entries are not allowed", "ZIP_SYMLINK_FORBIDDEN");
          const processedBytes = isRemote(dest.root)
            ? await this.extractEntryRemote(entry, zip, dest, remainingBytes, archive.password)
            : await this.extractEntry(entry, zip, dest, storedNames, remainingBytes, archive.password);
          remainingBytes -= processedBytes;
          progress.bytes(processedBytes);
          progress.files();
        }
      } catch (error) {
        throw mapZipArchiveError(error);
      } finally {
        if (zip.isOpen) zip.close();
      }
    }
    this.audit.write({
      actorType: "user",
      actorId: actor.id,
      action: "extract",
      rootId: dest.root.id,
      path: dest.logicalPath,
      target: { taskId: task.id, sources: sources.map((source) => ({ rootSlug: source.rootSlug, path: source.path })) },
      result: "success"
    });
    if (given !== undefined) {
      if (destination.options?.remember && archives.some((archive) => archive.password === given)) this.archivePasswords.add(actor.id, { password: given, note: "" });
      this.forgetPassword(task.id, { ...destination, options: {} });
    }
  }

  /** Also settles which of `passwords` opens the archive, by the few bytes each locked entry is checked with, before anything is written. */
  private async validateExtractEntries(zip: yauzl.ZipFile, passwords: string[], given: boolean): Promise<{ totalFiles: number; totalBytes: number; totalEntries: number; password?: string }> {
    let totalBytes = 0;
    let totalFiles = 0;
    let totalEntries = 0;
    let locked = false;
    const probes: Array<{ entry: yauzl.Entry; cipher: ZipCipher; head: Buffer }> = [];
    for await (const entry of zip.eachEntry()) {
      totalEntries += 1;
      if (totalEntries > maxExtractEntries) throw new AppError(413, "Zip contains too many entries", "ZIP_ENTRY_LIMIT");
      this.safeZipEntrySegments(entry);
      if (isZipSymlink(entry)) throw new AppError(400, "Symlink zip entries are not allowed", "ZIP_SYMLINK_FORBIDDEN");
      if (entry.isEncrypted() && !isZipDirectory(entry)) {
        const cipher = zipCipherOf(entry);
        if (!cipher) throw new AppError(400, "Unsupported zip entry", "INVALID_ZIP_ENTRY");
        locked = true;
        if (probes.length < maxPasswordProbes) probes.push({ entry, cipher, head: await readZipCipherHead(zip, entry, cipher) });
      } else if (!entry.isEncrypted() && !entry.canDecodeFileData()) {
        throw new AppError(400, "Unsupported zip entry", "INVALID_ZIP_ENTRY");
      }
      if (!isZipDirectory(entry)) {
        if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
          throw new AppError(400, "Invalid zip entry size", "INVALID_ZIP_ENTRY");
        }
        totalFiles += 1;
        totalBytes += entry.uncompressedSize;
        if (totalBytes > maxExtractBytes) throw new AppError(413, "Zip is too large to extract", "ZIP_SIZE_LIMIT");
      }
    }
    const password = locked ? passwords.find((candidate) => probes.every((probe) => zipPasswordFits(probe.entry, probe.cipher, probe.head, candidate))) : undefined;
    if (locked && password === undefined) {
      throw given ? new AppError(400, "Wrong archive password", "ZIP_PASSWORD_WRONG") : new AppError(400, "Archive password required", "ZIP_PASSWORD_REQUIRED");
    }
    return { totalFiles: Math.max(totalFiles, 1), totalBytes, totalEntries, password };
  }

  private async openZipEntry(zip: yauzl.ZipFile, entry: yauzl.Entry, password: string | undefined): Promise<Readable> {
    if (!entry.isEncrypted()) return zip.openReadStreamPromise(entry);
    const cipher = zipCipherOf(entry);
    if (!cipher || password === undefined) throw new AppError(400, "Unsupported zip entry", "INVALID_ZIP_ENTRY");
    return openEncryptedZipEntry(zip, entry, cipher, password);
  }

  private async extractEntry(entry: yauzl.Entry, zip: yauzl.ZipFile, dest: SafePath, storedNames: StoredNames, remainingBytes: number, password?: string): Promise<number> {
    const segments = this.safeZipEntrySegments(entry);
    if (this.paths.isTrash(dest.root, path.posix.join(dest.logicalPath, ...segments))) throw new AppError(400, "Unsafe zip entry", "UNSAFE_ZIP_ENTRY");
    const destinationPath = dest.absolutePath;
    const fileName = isZipDirectory(entry) ? undefined : segments.pop()!;
    // Folders merge into the one already there, spelled as it is stored; a file never lands beside its NFC/NFD twin.
    const resolved: string[] = [];
    let folder = destinationPath;
    for (const segment of segments) {
      const stored = (await storedNames.find(folder, segment)) ?? segment;
      await storedNames.add(folder, stored);
      resolved.push(stored);
      folder = path.join(folder, stored);
    }
    if (fileName !== undefined) {
      if (await storedNames.find(folder, fileName)) throw new AppError(409, "Target already exists", "TARGET_EXISTS");
      await storedNames.add(folder, fileName);
      resolved.push(fileName);
    }
    const target = safeJoin(destinationPath, resolved);
    if (isZipDirectory(entry)) {
      await assertNoExistingSymlinkSegments(destinationPath, target);
      await fsp.mkdir(target, { recursive: true });
      await assertRealPathInside(destinationPath, target);
      return 0;
    }
    const parent = path.dirname(target);
    await assertNoExistingSymlinkSegments(destinationPath, parent);
    await fsp.mkdir(parent, { recursive: true });
    await assertRealPathInside(destinationPath, parent);
    const limit = Math.min(remainingBytes, entry.uncompressedSize);
    if (entry.uncompressedSize > remainingBytes) throw new AppError(413, "Zip is too large to extract", "ZIP_SIZE_LIMIT");
    let written = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        written += chunk.length;
        if (written > limit) done(new AppError(413, "Zip is too large to extract", "ZIP_SIZE_LIMIT"));
        else done(null, chunk);
      }
    });
    await writeWhole(target, async (partial) => pipeline(await this.openZipEntry(zip, entry, password), bounded, createWriteStream(partial, { flags: "wx", mode: 0o666 })));
    return written;
  }

  private async extractEntryRemote(entry: yauzl.Entry, zip: yauzl.ZipFile, dest: SafePath, remainingBytes: number, password?: string): Promise<number> {
    const segments = this.safeZipEntrySegments(entry);
    const target = path.posix.join(dest.logicalPath, ...segments);
    if (this.storage.remote.isTrash(dest.root, target)) throw new AppError(400, "Unsafe zip entry", "UNSAFE_ZIP_ENTRY");
    if (this.storage.isFixed(dest.root, target)) throw sharesAreFixed();
    if (isZipDirectory(entry)) {
      await this.storage.remote.mkdir(dest.root, target);
      return 0;
    }
    if (await this.storage.remote.stat(dest.root, target)) throw new AppError(409, "Target already exists", "TARGET_EXISTS");
    const limit = Math.min(remainingBytes, entry.uncompressedSize);
    if (entry.uncompressedSize > remainingBytes) throw new AppError(413, "Zip is too large to extract", "ZIP_SIZE_LIMIT");
    let written = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        written += chunk.length;
        if (written > limit) done(new AppError(413, "Zip is too large to extract", "ZIP_SIZE_LIMIT"));
        else done(null, chunk);
      }
    });
    const input = await this.openZipEntry(zip, entry, password);
    const output = new PassThrough();
    const extraction = pipeline(input, bounded, output);
    try {
      await this.storage.remote.write(dest.root, target, output, { replace: false });
      await extraction;
    } catch (error) {
      input.destroy();
      output.destroy();
      const failure = await extraction.then(() => error, (reason: unknown) => reason);
      // Only at its end is an entry known to have been unlocked with the wrong password; by then it is all there.
      if (failure instanceof ZipPasswordError) {
        await this.storage.remote.remove(dest.root, target, false).catch(() => undefined);
        throw failure;
      }
      throw error;
    }
    return written;
  }

  private safeZipEntrySegments(entry: yauzl.Entry): string[] {
    // Archives made on macOS carry NFD names; extracted files are new, so they are written in NFC.
    const name = nfc(zipEntryName(entry).replaceAll("\\", "/"));
    if (!name || name.includes("\0") || name.startsWith("/") || /^[A-Za-z]:\//.test(name)) {
      throw new AppError(400, "Unsafe zip entry", "UNSAFE_ZIP_ENTRY");
    }
    const segments = name.split("/").filter(Boolean);
    // Kago clears away or moves back what it finds under its own names, so no archive may plant one.
    if (segments.length === 0 || segments.some((segment) => segment === "." || segment === ".." || isReservedName(segment))) {
      throw new AppError(400, "Unsafe zip entry", "UNSAFE_ZIP_ENTRY");
    }
    return segments;
  }

  /** Checks again what a run of a sync was allowed when it was queued. */
  async assertSyncTask(actor: Actor, task: FileTask): Promise<void> {
    await this.assertSync(actor, syncSpecOf(task));
  }

  /** Whether the actor may run this sync as things stand: checks both ends and returns the folders they are. */
  async assertSync(actor: Actor, spec: SyncSpec): Promise<{ source: SafePath; destination: SafePath }> {
    const folder = async (endpoint: SyncEndpoint): Promise<SafePath> => {
      const safe = await this.paths.resolveExisting(endpoint.rootSlug, endpoint.path);
      if (!(await this.storage.stat(safe)).isDirectory()) throw new AppError(400, "Path is not a folder", "NOT_FOLDER");
      return safe;
    };
    const source = await folder(spec.source);
    const destination = await folder(spec.destination);
    this.permissions.require(actor, "view", source.root, source.logicalPath);
    this.permissions.require(actor, "edit", destination.root, destination.logicalPath);
    // What lands in the destination would be new shares if it were the top of a whole server.
    this.assertNotFixed(destination, "new");
    if (await this.paths.overlap(source, destination)) throw new AppError(400, "The source and the destination overlap", "SYNC_OVERLAP");
    return { source, destination };
  }

  /** Whether a folder has something of anyone's in it, and not only what a system or Kago leaves there for itself. */
  private async holdsAnything(folder: SafePath): Promise<boolean> {
    return (await this.storage.names(folder)).some((name) => !isSystemFile(name));
  }

  async runSync(task: FileTask, actor: Actor, progress: TaskProgress): Promise<void> {
    const spec = syncSpecOf(task);
    const { source, destination } = await this.assertSync(actor, spec);
    progress.show(source.logicalPath);
    const mirror = spec.options.mode === "mirror";
    // A source with nothing in it is far more often a disk that is not mounted than a folder someone emptied, and a mirror of it deletes all there is at the destination for good.
    if (mirror && !(await this.holdsAnything(source)) && (await this.holdsAnything(destination))) throw new RunFailure("source_empty", null);
    const stopped = () => progress.stopped();
    // rclone names what it carries from the folder the run starts in: the source.
    const onBytes = transferProgress((bytes) => progress.quiet.bytes(bytes), (carried) => progress.quiet.show(path.posix.join(source.logicalPath, carried)));
    // A trial run changes nothing; what it would have changed is what it leaves behind. Of a real run only the counts are kept.
    const trial = spec.options.dryRun;
    const report = trial ? new SyncReport() : new SyncReport(0);

    const from = this.rcloneAddress(source);
    const to = this.rcloneAddress(destination);
    let total = 0;
    // Where times cannot be kept, a file of the same size is taken to have changed when the source's is the newer.
    const byAge = isRemote(destination.root) && (await this.storage.remote.keepsNoTimes(destination.root));
    // The trash, and what is half made, is Kago's own business at either end.
    const excluded = [`${KAGO_PREFIX}*`, `${KAGO_PREFIX}*/**`];
    try {
      if (trial) {
        await runRclone(
          this.appDataDir,
          [
            mirror ? "sync" : "copy",
            "--dry-run",
            "--create-empty-src-dirs",
            ...(byAge ? ["--update", "--use-server-modtime"] : []),
            ...excluded.flatMap((rule) => ["--exclude", rule]),
            "--",
            joinFs(from.fs, from.remote),
            joinFs(to.fs, to.remote)
          ],
          (entry) => report.addRcloneLog(entry),
          stopped
        );
      } else {
        await this.storage.remote.client.runJob(
          mirror ? "sync/sync" : "sync/copy",
          {
            srcFs: joinFs(from.fs, from.remote),
            dstFs: joinFs(to.fs, to.remote),
            createEmptySrcDirs: true,
            _config: byAge ? { UpdateOlder: true, UseServerModTime: true } : {},
            _filter: { ExcludeRule: excluded }
          },
          (stats) => {
            if (stats.totalBytes > total) {
              total = stats.totalBytes;
              progress.totalBytes(total);
            }
            onBytes(stats);
            // The last of these is the whole of the job.
            report.countRcloneStats(stats);
          },
          stopped
        );
      }
    } catch (error) {
      if (error instanceof RcloneJobStopped) throw new TaskCancelledError();
      throw transferFailure(error);
    }
    this.db
      .prepare("INSERT OR REPLACE INTO task_reports (task_id, summary_json, stats_json, changes_json) VALUES (?, ?, ?, ?)")
      .run(task.id, JSON.stringify({ ...report.summary, truncated: report.truncated }), JSON.stringify(report.stats()), JSON.stringify(report.changes));
    this.audit.write({
      actorType: "user",
      actorId: actor.id,
      action: "sync",
      rootId: destination.root.id,
      path: destination.logicalPath,
      target: { taskId: task.id, jobId: spec.jobId, mode: spec.options.mode, dryRun: spec.options.dryRun },
      result: "success"
    });
    progress.files();
  }

  private async assertTaskPermissions(actor: Actor, input: z.infer<typeof taskInputSchema>): Promise<void> {
    if (input.type === "copy" || input.type === "move") {
      const destination = this.requiredDestination(input);
      const dest = await this.paths.resolveExisting(destination.rootSlug, destination.path);
      this.permissions.require(actor, "edit", dest.root, dest.logicalPath);
      for (const source of input.sources) {
        const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
        this.permissions.require(actor, input.type === "move" ? "edit" : "view", safe.root, safe.logicalPath);
        if (input.type === "move") this.assertNotFixed(safe);
        else if (safe.logicalPath === "/") throw new AppError(400, "Invalid path", "INVALID_PATH");
        this.assertNotFixed(dest, this.storage.name(safe));
        if (isRemote(safe.root) || isRemote(dest.root)) this.assertNotIntoItself(safe, dest);
        else await assertTargetOutsideSource(safe.absolutePath, path.join(dest.absolutePath, path.basename(safe.absolutePath)));
      }
      return;
    }

    if (input.type === "delete_to_trash" || input.type === "delete") {
      for (const source of input.sources) {
        const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
        this.permissions.require(actor, "edit", safe.root, safe.logicalPath);
        this.assertNotFixed(safe);
      }
      return;
    }

    if (input.type === "empty_trash") {
      // Which of them are the actor's to remove is asked of each as its turn comes.
      if (input.sources.some((source) => source.rootSlug !== "trash")) throw new AppError(404, "Trash item not found", "TRASH_ITEM_NOT_FOUND");
      return;
    }

    if (input.type === "restore_trash") {
      for (const source of input.sources) {
        if (source.rootSlug !== "trash") throw new AppError(400, "Invalid restore source", "INVALID_RESTORE_SOURCE");
        const item = this.trash.getRestorable(actor, source.path);
        await this.requireRestorePermission(actor, item);
      }
      return;
    }

    if (input.type === "compress") {
      const destination = this.requiredDestination(input);
      const dest = await this.paths.resolveForCreate(destination.rootSlug, destination.path);
      this.permissions.require(actor, "edit", dest.root, path.posix.dirname(dest.logicalPath));
      for (const source of input.sources) {
        const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
        this.permissions.require(actor, "view", safe.root, safe.logicalPath);
      }
      return;
    }

    if (input.type === "extract") {
      const destination = this.requiredDestination(input);
      const dest = await this.paths.resolveExisting(destination.rootSlug, destination.path);
      this.permissions.require(actor, "edit", dest.root, dest.logicalPath);
      for (const source of input.sources) {
        const safe = await this.paths.resolveExisting(source.rootSlug, source.path);
        this.permissions.require(actor, "view", safe.root, safe.logicalPath);
      }
    }
  }

  private requiredDestination(input: z.infer<typeof taskInputSchema>): { rootSlug: string; path: string } {
    if (!input.destination) throw new AppError(400, "Destination required", "DESTINATION_REQUIRED");
    return input.destination;
  }

  private async requireRestorePermission(actor: Actor, item: RestorableTrashItem): Promise<void> {
    // The folder may have gone since, and is then made again where it was.
    const { root } = await this.paths.resolveRootById(item.original_root_id, "/");
    this.permissions.require(actor, "edit", root, path.posix.dirname(item.original_path));
  }

  private taskInputFromTask(task: FileTask): z.infer<typeof taskInputSchema> {
    const sources = JSON.parse(task.sources_json) as Array<{ rootSlug: string; path: string }>;
    const destination = task.destination
      ? JSON.parse(task.destination) as { rootSlug?: string; path?: string; options?: CompressOptions | ExtractOptions }
      : undefined;
    return taskInputSchema.parse({
      type: task.type,
      sources,
      destination: destination?.rootSlug && destination.path ? { rootSlug: destination.rootSlug, path: destination.path } : undefined,
      options: destination?.options
    });
  }
}

/** Where a source of a copy or move ends up: `occupant` is what has its name there, when that makes way or takes it in. */
type Landing = { mode: "new" | "skip" | "keep" | "replace" | "merge"; name: string; directory: boolean; clash?: Clash; occupant?: FolderEntry };

function syncSpecOf(task: FileTask): SyncSpec {
  const spec = (JSON.parse(task.destination ?? "{}") as { sync?: SyncSpec }).sync;
  if (!spec) throw new AppError(400, "Invalid sync task", "INVALID_SYNC_TASK");
  return { ...spec, source: syncEndpointSchema.parse(spec.source), destination: syncEndpointSchema.parse(spec.destination), options: syncOptionsSchema.parse(spec.options ?? {}) };
}

/** rclone's reasons are for the log; the task says only that the transfer failed or was refused, unless Kago itself refused it. */
function transferFailure(error: unknown): unknown {
  if (error instanceof AppError || error instanceof TaskCancelledError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  logger.warn("transfer failed", reason);
  // What rclone says goes on in the last line it gives, as "Failed to sync with 2 errors: last error was: ..." ends with it.
  const detail = trimDetail(reason.split(/\r?\n/).filter((line) => line.trim()).at(-1)?.replace(/^.*last error was:\s*/i, "") ?? "");
  const kind = refusedForPermission(reason) ? "permission" : (classifyRclone(reason) ?? "unknown");
  // Either end may have refused, and rclone does not say which: the disk here, or the account of a remote location.
  if (kind === "permission") return new RunFailure(kind, detail, { statusCode: 502, message: "The transfer was refused for lack of permission at one end. An administrator needs to check the account Kago runs as, or the one a remote location signs in with.", code: "TRANSFER_PERMISSION_DENIED" });
  if (kind === "no_space") return new RunFailure(kind, detail, { statusCode: 507, message: "There is no room left at the destination for this", code: "TRANSFER_NO_SPACE" });
  if (kind === "not_found" || kind === "unreachable") return new RunFailure(kind, detail);
  return new RunFailure("unknown", detail, { statusCode: 502, message: "The transfer failed", code: "TRANSFER_FAILED" });
}

/** Gives each source that is to be kept beside its namesake a name neither the folder nor another source has. */
function nameKept(landings: Landing[], there: FolderNames): void {
  // Names that differ only in case count as one, as a volume that does not mind it cannot hold both.
  const key = (name: string) => nfc(name).toLowerCase();
  const names = new Set([...there.entries.map((entry) => entry.name), ...landings.map((landing) => landing.name)].map(key));
  for (const landing of landings) {
    if (landing.mode !== "keep") continue;
    landing.name = freeName((candidate) => names.has(key(candidate)), nfc(landing.name), landing.directory);
    landing.mode = "new";
    names.add(key(landing.name));
  }
}

function taskFailureMessage(error: unknown): string {
  const refusal = fileSystemRefusal(error);
  if (refusal) return refusal.message;
  if (error instanceof AppError) return error.message;
  if (error instanceof RcloneError) return remoteFailure(error).message;
  if (errnoIs(error, "ENOENT") || errnoIs(error, "ENOTDIR")) return "Path not found";
  // A task whose saved settings no longer parse, as a job's spec edited in the database or from an older version would be.
  if (error instanceof Error && error.name === "ZodError") return "This task’s settings are not valid";
  return "Task failed";
}

/** A task's input as the audit log may keep it. */
function withoutPassword(input: z.infer<typeof taskInputSchema>): z.infer<typeof taskInputSchema> {
  return input.options?.password ? { ...input, options: { ...input.options, password: "[redacted]" } } : input;
}

function mapZipArchiveError(error: unknown): unknown {
  if (error instanceof ZipPasswordError) return new AppError(400, "Wrong archive password", "ZIP_PASSWORD_WRONG");
  if (error instanceof Error && /^(?:absolute path:|invalid relative path:|invalid characters in fileName:)/.test(error.message)) {
    return new AppError(400, "Unsafe zip entry", "UNSAFE_ZIP_ENTRY");
  }
  if (isDamagedZip(error)) return new AppError(400, "Not a readable zip archive", "INVALID_ZIP");
  return error;
}

/**
 * What yauzl and zlib say of bytes that are not a zip, or a zip cut short or broken inside. Matched by their words:
 * neither gives these errors a code of their own, and a disk error or a cancelled task must not be taken for one.
 */
function isDamagedZip(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof AppError) return false;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR") return true;
  if (code !== undefined) return false;
  return /signature|end of central directory|invalid (?:comment length|zip64|code lengths|distance|block type|stored block)|unsupported compression|not supported|overflows file bounds|bytes in the stream|unexpected EOF|size mismatch|too many length or distance/i.test(error.message);
}

function safeJoin(rootPath: string, segments: string[]): string {
  const target = path.resolve(rootPath, ...segments);
  const relative = path.relative(rootPath, target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new AppError(400, "Unsafe zip entry", "UNSAFE_ZIP_ENTRY");
  }
  return target;
}

async function assertRealPathInside(rootPath: string, targetPath: string): Promise<void> {
  const rootReal = await fsp.realpath(rootPath);
  const targetReal = await fsp.realpath(targetPath);
  const relative = path.relative(rootReal, targetReal);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new AppError(403, "Extract target escapes destination", "ZIP_TARGET_ESCAPES_DESTINATION");
  }
}

async function assertNoExistingSymlinkSegments(rootPath: string, targetPath: string): Promise<void> {
  const relative = path.relative(rootPath, targetPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new AppError(403, "Extract target escapes destination", "ZIP_TARGET_ESCAPES_DESTINATION");
  }
  if (!relative) return;

  let current = rootPath;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = await fsp.lstat(current);
    } catch (error) {
      if (errnoIs(error, "ENOENT")) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new AppError(403, "Symlink paths are not allowed", "SYMLINK_FORBIDDEN");
    }
  }
}


