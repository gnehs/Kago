import { useEffect, useReducer } from "react";
import { formatDuration, formatSize, formatWholeSize } from "@/lib/format";
import { taskDestinationName, taskSecondsLeft, taskSubject } from "@/lib/taskLayout";
import type { FileTask } from "@/types/kago";
import { t } from "@/lib/i18n";

const typeLabels: Record<FileTask["type"], string> = {
  copy: t("Copy"),
  move: t("Move"),
  compress: t("Compress"),
  extract: t("Extract"),
  delete_to_trash: t("Move to Trash"),
  delete: t("Delete"),
  restore_trash: t("Restore from Trash"),
  empty_trash: t("Empty Trash"),
  sync: t("Sync"),
  convert: t("Convert"),
  remux: t("Repack")
};

const statusMeta: Record<string, { label: string; tone: "neutral" | "accent" | "success" | "warning" | "danger" }> = {
  queued: { label: t("Queued"), tone: "neutral" },
  running: { label: t("Running"), tone: "accent" },
  cancelling: { label: t("Cancelling"), tone: "neutral" },
  paused: { label: t("Paused"), tone: "warning" },
  done: { label: t("Done"), tone: "success" },
  failed: { label: t("Failed"), tone: "danger" },
  cancelled: { label: t("Cancelled"), tone: "neutral" },
  interrupted: { label: t("Interrupted"), tone: "danger" }
};

/** What a kind of task is called, for the ones that are only known by their type; a type this does not know is as it came. */
export const taskTypeName = (type: string) => typeLabels[type as FileTask["type"]] ?? type;
export const taskTypeLabel = (task: FileTask) => typeLabels[task.type] ?? task.type;
export const taskStatus = (task: { status: string }) => statusMeta[task.status] ?? { label: task.status, tone: "neutral" as const };
export const isActiveTask = (task: { status: string }) => ["queued", "running", "cancelling", "paused"].includes(task.status);
/** How long moving to the Trash, or deleting, may run before it is shown as the work it has turned out to be. */
const QUIET_MS = 2000;
/** When this tab first saw each such task under way. The server's clock is not this one's, so its times are not compared. */
const firstSeen = new Map<string, number>();

/**
 * The tasks to show among the live ones. Moving to the Trash, or deleting, looks instant to the user and is over
 * in a moment on one disk, so it is left out unless it goes wrong, or goes on: across disks, or through a great
 * many files, it takes minutes, and then it is counted like any other.
 */
export function useShownTasks(tasks: FileTask[]): FileTask[] {
  const [, wake] = useReducer((count: number) => count + 1, 0);
  const at = Date.now();
  const quick = tasks.filter((task) => (task.type === "delete_to_trash" || task.type === "delete") && isActiveTask(task));
  for (const task of quick) if (!firstSeen.has(task.id)) firstSeen.set(task.id, at);
  const due = Math.min(...quick.map((task) => firstSeen.get(task.id)! + QUIET_MS).filter((time) => time > at));
  useEffect(() => {
    for (const id of firstSeen.keys()) if (!quick.some((task) => task.id === id)) firstSeen.delete(id);
    if (!Number.isFinite(due)) return;
    const timer = setTimeout(wake, due - Date.now());
    return () => clearTimeout(timer);
  });
  return tasks.filter((task) => {
    if (task.type !== "delete_to_trash" && task.type !== "delete") return true;
    return isActiveTask(task) ? at >= firstSeen.get(task.id)! + QUIET_MS : task.status !== "done";
  });
}
export const canCancelTask = (task: FileTask) => ["queued", "paused", "running"].includes(task.status);
export const isFinishedTask = (task: FileTask) => !isActiveTask(task);
export const canRetryTask = (task: FileTask) => ["failed", "cancelled", "interrupted"].includes(task.status);

/** Whether a task under way has yet to start on its work: it is adding up what there is to do, or fetching it. How far along it is cannot be told. */
export const isCountingTask = (task: FileTask) => Boolean(task.phase) && (task.status === "running" || task.status === "cancelling");

export const taskProgressValue = (task: FileTask) => (isCountingTask(task) ? 0 : task.total_bytes > 0 ? task.processed_bytes : task.processed_files);
export const taskProgressMax = (task: FileTask) => Math.max(task.total_bytes > 0 ? task.total_bytes : task.total_files, 1);

/** How far along a task is, from 0 to 1. */
export const taskFraction = (task: FileTask) => taskProgressValue(task) / taskProgressMax(task);

/** All the work as the top bar and its panel name it: what is under way, how many of it are uploads, and what waits. */
export function workCountLabel({ running, waiting, uploading }: { running: number; waiting: number; uploading: number }) {
  if (running === 0 && waiting === 0) return null;
  const parts = [];
  if (running > 0) parts.push(t("{count} in progress", { count: running }));
  if (waiting > 0) parts.push(t("{count} waiting", { count: waiting }));
  const counted = parts.join(" · ");
  return uploading > 0 ? t("{counted} ({count} upload) | {counted} ({count} uploads)", { counted, count: uploading }) : counted;
}


export function taskProgressLabel(task: FileTask) {
  if (isCountingTask(task)) {
    if (task.phase !== "counting") return t("Getting ready…");
    const found = t("Counting… {count} item found | Counting… {count} items found", { count: task.total_files });
    return task.total_bytes > 0 ? `${found} · ${formatWholeSize(task.total_bytes)}` : found;
  }
  const files = t("{done}/{total} items", { done: task.processed_files, total: Math.max(task.total_files, 1) });
  return task.total_bytes > 0 ? `${formatWholeSize(task.processed_bytes)} / ${formatWholeSize(task.total_bytes)} · ${files}` : files;
}

/**
 * What a task is doing, in the parts the title sets in different weights: the verb, what it works on, and where
 * it goes. A location's root has no name of its own in a path, so it is called what the location is.
 */
export function taskSentence(task: FileTask, rootName: (slug: string) => string | undefined): { verb: string; subject: string | null; destination: string | null } {
  const subject = taskSubject(task);
  const destination = taskDestinationName(task) ?? (task.destination ? rootName(task.destination.rootSlug) ?? null : null);
  return {
    verb: taskTypeLabel(task),
    subject: subject ? (subject.more > 0 ? t("{name} and {count} more", { name: subject.name, count: subject.more }) : subject.name) : null,
    destination
  };
}

/** How long a running task has left, once it can be told. */
export function taskLeftLabel(task: FileTask): string | null {
  const seconds = taskSecondsLeft(task);
  return seconds === null ? null : t("{duration} left", { duration: formatDuration(seconds) });
}

/** How fast a running task is going, once that can be told and while it is going at all. */
/** A video being converted is told by its frames a second and how tall it comes out; anything else by its bytes. */
export function taskSpeedLabel(task: FileTask): string | undefined {
  if (task.status !== "running") return undefined;
  if (task.pace?.fps && task.pace.height) return `${Math.round(task.pace.fps)}fps@${task.pace.height}p`;
  return task.speed ? `${formatSize(task.speed)}/s` : undefined;
}

/**
 * The server reports task failures in English; the ones a user can act on are worded for a task rather than a request.
 * Messages the server sends that a locale already words as they stand are listed too, so that this is the one place to see
 * what a failed task can say, and the dictionaries keep what is sent. A message with a variable part would not match here;
 * none of these has one.
 */
const errorLabels: Record<string, string> = {
  "Target already exists": t("The destination already has an item with that name"),
  "Multiple sources resolve to the same target": t("Some of the selected items share a name"),
  "Cannot copy or move a folder into itself": t("A folder can’t be put inside itself"),
  "Path not found": t("The source or destination no longer exists"),
  "Symlink paths are not allowed": t("Symbolic links aren’t supported"),
  "Task failed": t("An unexpected error occurred"),
  "Not a readable zip archive": t("Not a readable zip archive"),
  "This task’s settings are not valid": t("This task’s settings are not valid"),
  "The remote location could not be reached": t("The remote location could not be reached"),
  "The remote location refused this: the account Kago signs in with has no permission there": t("The remote location refused this: the account Kago signs in with has no permission there"),
  "The transfer was refused for lack of permission at one end. An administrator needs to check the account Kago runs as, or the one a remote location signs in with.": t("The transfer was refused for lack of permission at one end. An administrator needs to check the account Kago runs as, or the one a remote location signs in with."),
  "The transfer failed": t("The transfer failed"),
  "There is no room left at the destination for this": t("There is no room left at the destination for this"),
  "This file can’t be read as media": t("This file can’t be read as media"),
  "This file’s codec or format can’t be converted here": t("This file’s codec or format can’t be converted here"),
  "This server’s ffmpeg can’t make the chosen format": t("This server’s ffmpeg can’t make the chosen format"),
  "Reading this file took too long": t("Reading this file took too long"),
  "ffmpeg is not installed on the server": t("ffmpeg is not installed on the server")
};

export const taskErrorLabel = (message: string) => errorLabels[message] ?? t(message);

/** A finished compress task leaves a zip the user usually wants to download. */
export const compressDownloadTarget = (task: FileTask) => (task.type === "compress" && task.status === "done" ? task.destination : null);
