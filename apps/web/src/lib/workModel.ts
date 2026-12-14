import type { FileTask } from "../types/kago";
import type { UploadPhase } from "../stores/uploads";
import { groupTasks } from "./taskLayout.ts";

/**
 * Work is a server task or an upload from this tab. Both are shown the same way, in the same places: the top bar's
 * button and panel, the notifications and the tasks window all read them through this.
 */
export type UploadLike = { id: number; phase: UploadPhase; loaded: number; total: number; endedAt?: number };
export type Work<U extends UploadLike = UploadLike> = { kind: "task"; task: FileTask } | { kind: "upload"; upload: U };

/** Under way, waiting its turn, wanting a look, or over. */
export type WorkStage = "running" | "waiting" | "attention" | "finished";

const uploadStages: Record<UploadPhase, WorkStage> = { reading: "running", uploading: "running", processing: "running", queued: "waiting", failed: "attention", done: "finished", cancelled: "finished" };
const taskStages: Record<FileTask["status"], WorkStage> = { running: "running", cancelling: "running", queued: "waiting", paused: "waiting", failed: "attention", interrupted: "attention", done: "finished", cancelled: "finished" };

export const uploadStage = (upload: { phase: UploadPhase }) => uploadStages[upload.phase];
export const taskStage = (task: { status: FileTask["status"] }) => taskStages[task.status] ?? "finished";

/** How far along an upload is, from 0 to 1; nothing while that cannot be told. */
export const uploadFraction = (upload: UploadLike) => (upload.phase === "reading" || upload.total <= 0 ? null : Math.min(1, upload.loaded / upload.total));

/**
 * In the order the tasks window shows them: what is under way and what wants a look first (uploads, which stop
 * with the tab, ahead of tasks), then the queue, then what is over (this tab's uploads, newest first, then tasks).
 */
export function groupWork<U extends UploadLike>(tasks: FileTask[], uploads: U[]): { pinned: Work<U>[]; queue: Work<U>[]; finished: Work<U>[] } {
  const grouped = groupTasks(tasks);
  const of = (stage: WorkStage) => uploads.filter((upload) => uploadStage(upload) === stage).map((upload): Work<U> => ({ kind: "upload", upload }));
  const task = (list: FileTask[]) => list.map((entry): Work<U> => ({ kind: "task", task: entry }));
  const running = grouped.pinned.filter((entry) => taskStage(entry) === "running");
  const attention = grouped.pinned.filter((entry) => taskStage(entry) === "attention");
  const ended = uploads
    .filter((upload) => uploadStage(upload) === "finished")
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .map((upload): Work<U> => ({ kind: "upload", upload }));
  return {
    pinned: [...of("running"), ...task(running), ...task(attention), ...of("attention")],
    queue: [...task(grouped.queue.filter((entry) => entry.status === "queued")), ...of("waiting"), ...task(grouped.queue.filter((entry) => entry.status === "paused"))],
    finished: [...ended, ...task(grouped.finished)]
  };
}

/**
 * All the work taken together, as the top bar tells it: how much is under way and how much waits, how many of
 * those are uploads, and how far along what is under way is (each piece counting the same).
 */
export function workSummary(tasks: FileTask[], uploads: UploadLike[], taskFraction: (task: FileTask) => number) {
  let running = 0;
  let waiting = 0;
  let uploading = 0;
  let sum = 0;
  for (const task of tasks) {
    const stage = taskStage(task);
    if (stage === "running") {
      running += 1;
      sum += taskFraction(task);
    } else if (stage === "waiting") waiting += 1;
  }
  for (const upload of uploads) {
    const stage = uploadStage(upload);
    if (stage === "running") {
      running += 1;
      sum += uploadFraction(upload) ?? 0;
    } else if (stage === "waiting") waiting += 1;
    if (stage === "running" || stage === "waiting") uploading += 1;
  }
  return { running, waiting, uploading, progress: running > 0 ? sum / running : 0 };
}
