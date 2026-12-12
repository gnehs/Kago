import path from "node:path";
import type { TaskPace as Pace } from "@kago/contract";
import type { Db } from "../db/db.js";
import { row } from "../db/db.js";
import { AppError } from "../lib/errors.js";
import { nfc } from "../lib/filename.js";
import { now } from "../lib/ids.js";
import type { Found } from "../lib/tree-ops.js";
import type { EventPublisher } from "../ws/events.js";
import type { SafePath } from "./path.service.js";
import { sqlStatuses, type FileTask } from "./types.js";

const flushIntervalMs = 500;
const flushBytes = 1024 * 1024 * 16;
const cancelCheckIntervalMs = 300;
/** A worker still holds these, and may write what it has counted. */
const heldStatuses = sqlStatuses(["running", "cancelling"]);

/** Thrown inside a running task once its row is no longer `running`. */
export class TaskCancelledError extends Error {}

/** How a running task hears of what its work is doing, and says when to give up. */
export type TaskHandle = {
  show(currentPath: string): void;
  totals(files: number, bytes: number): void;
  bytes(bytes: number): void;
  files(files: number): void;
  /** How many frames a second a video is being made at, and how tall it comes out. */
  pace(fps: number, height: number | null): void;
  stopped(): boolean;
};

/** What has been told since the row was last written. */
type Pending = {
  files: number;
  bytes: number;
  currentPath?: string;
  /** A file named by where it is on disk, within `within`; turned into `currentPath` as the row is written. */
  absolute?: string;
  within?: SafePath;
  pace?: Pace;
};

/**
 * How one running task tells how it is getting on. What it tells is written to its row a few times a second.
 * `show`, `files` and `bytes` also stop the task, by throwing `TaskCancelledError`, once its row is no longer
 * `running`. `quiet` tells the same without that, for work that is stopped some other way and asks `stopped`.
 */
export class TaskProgress {
  readonly quiet: TaskHandle = {
    show: (currentPath) => this.name(currentPath),
    totals: (files, bytes) => this.totals(files, bytes),
    bytes: (bytes) => {
      if (bytes > 0) this.add(0, bytes);
    },
    files: (files) => {
      if (files > 0) this.add(files, 0);
    },
    pace: (fps, height) => {
      this.pending.pace = { fps, height };
      this.write();
    },
    stopped: () => this.stopped()
  };
  private pending: Pending = { files: 0, bytes: 0 };
  private writtenAt = 0;
  private checkedAt = 0;

  constructor(
    private readonly db: Db,
    private readonly events: EventPublisher,
    private readonly task: Pick<FileTask, "id" | "created_by">
  ) {}

  /** Names what the task is busy with. */
  show(currentPath: string): void {
    this.check();
    this.name(currentPath);
  }

  files(files = 1): void {
    this.check();
    this.add(Math.max(files, 0), 0);
  }

  bytes(bytes: number): void {
    if (bytes <= 0) return;
    this.check();
    this.add(0, bytes);
  }

  /**
   * Names a file of a local tree being worked on, given where it is on disk, without asking whether the task goes
   * on. What the walk calls this for is every file, so only the disk path is kept; it becomes a path in the location
   * when the row is written, which is once in a while.
   */
  showWithin(within: SafePath, absolute: string): void {
    this.pending.within = within;
    this.pending.absolute = absolute;
    this.write();
  }

  /**
   * Reports on a task that is still adding up what it has to do, which on a hard disk with many files is minutes
   * of its time: what it has found so far stands as its totals, told a few times a second, and it stops here when
   * asked to. `totals` ends the count with what there is in all.
   */
  counter(): Found {
    let files = 0;
    let bytes = 0;
    let toldAt = 0;
    return (moreFiles, moreBytes) => {
      files += moreFiles;
      bytes += moreBytes;
      if (Date.now() - toldAt < flushIntervalMs) return;
      toldAt = Date.now();
      this.check();
      this.setTotals(files, bytes, "counting");
    };
  }

  totals(files: number, bytes: number): void {
    this.flush();
    this.setTotals(Math.max(files, 1), Math.max(bytes, 0), null);
  }

  /** A remote file is fetched whole before the task can count anything in it. */
  preparing(): void {
    this.setTotals(1, 0, "preparing");
  }

  /** What the task has to carry in all, as the work going on finds out. */
  totalBytes(bytes: number): void {
    this.db.prepare("UPDATE tasks SET total_bytes = ?, updated_at = ? WHERE id = ?").run(bytes, now(), this.task.id);
    this.events.publish({ type: "task.progress", userId: this.task.created_by, taskId: this.task.id, patch: { total_bytes: bytes } });
  }

  stopped(): boolean {
    return this.read<{ status: string }>("status").status !== "running";
  }

  /** Writes what is still to be written: before the task ends, when its row stops taking it. */
  flush(): void {
    this.write(true);
  }

  /** Throttled so it costs one row read every few hundred ms at most. */
  private check(): void {
    const ts = Date.now();
    if (ts - this.checkedAt < cancelCheckIntervalMs) return;
    this.checkedAt = ts;
    if (this.stopped()) throw new TaskCancelledError();
  }

  private name(currentPath: string): void {
    this.pending.currentPath = currentPath;
    this.pending.absolute = undefined;
    this.write();
  }

  private add(files: number, bytes: number): void {
    this.pending.files += files;
    this.pending.bytes += bytes;
    this.write();
  }

  private setTotals(files: number, bytes: number, phase: "counting" | "preparing" | null): void {
    this.db.prepare(`UPDATE tasks SET total_files = ?, total_bytes = ?, phase = ?, updated_at = ? WHERE id = ? AND status IN (${heldStatuses})`).run(files, bytes, phase, now(), this.task.id);
    this.events.publish({ type: "task.progress", userId: this.task.created_by, taskId: this.task.id, patch: { total_files: files, total_bytes: bytes, phase } });
  }

  private write(force = false): void {
    const pending = this.pending;
    const ts = Date.now();
    if (!force && this.writtenAt !== 0 && ts - this.writtenAt < flushIntervalMs && pending.bytes < flushBytes) return;
    if (pending.absolute !== undefined && pending.within) {
      const logical = logicalWithin(pending.within, pending.absolute);
      if (logical) pending.currentPath = logical;
      pending.absolute = undefined;
    }
    if (!pending.currentPath && pending.files === 0 && pending.bytes === 0 && !pending.pace) return;

    this.db
      .prepare(
        `UPDATE tasks
        SET current_path = COALESCE(?, current_path),
            processed_files = processed_files + ?,
            processed_bytes = processed_bytes + ?,
            pace_fps = COALESCE(?, pace_fps),
            pace_height = CASE WHEN ? IS NULL THEN pace_height ELSE ? END,
            updated_at = ?
        WHERE id = ? AND status IN (${heldStatuses})`
      )
      .run(pending.currentPath ?? null, pending.files, pending.bytes, pending.pace?.fps ?? null, pending.pace?.fps ?? null, pending.pace?.height ?? null, now(), this.task.id);

    const task = this.read<Pick<FileTask, "processed_files" | "processed_bytes" | "current_path">>("processed_files, processed_bytes, current_path");
    const patch: Partial<FileTask> = { processed_files: task.processed_files, processed_bytes: task.processed_bytes };
    if (pending.currentPath) patch.current_path = task.current_path;
    this.events.publish({ type: "task.progress", userId: this.task.created_by, taskId: this.task.id, patch });

    // Once written in full, the next thing told is written at once.
    this.pending = force ? { files: 0, bytes: 0 } : { files: 0, bytes: 0, within: pending.within };
    this.writtenAt = force ? 0 : ts;
  }

  private read<T>(columns: string): T {
    const found = row<T>(this.db.prepare(`SELECT ${columns} FROM tasks WHERE id = ?`).get(this.task.id));
    if (!found) throw new AppError(404, "Task not found", "TASK_NOT_FOUND");
    return found;
  }
}

/** Where a path on disk under `within` is in its location, or null for one that is not under it. Never a host path. */
function logicalWithin(within: SafePath, absolute: string): string | null {
  const relative = path.relative(within.absolutePath, absolute);
  if (relative === "") return within.logicalPath;
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return path.posix.join(within.logicalPath, ...relative.split(path.sep).map(nfc));
}
