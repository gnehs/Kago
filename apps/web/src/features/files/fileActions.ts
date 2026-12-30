import type { QueryClient } from "@tanstack/react-query";
import { invalidateKeys } from "@/api/invalidations";
import { keys } from "@/api/keys";
import { api, apiTask, downloadUrl, zipDownloadUrl } from "@/api/client";
import { dropLeft } from "@/api/hooks";
import { errorMessage, formatSize } from "@/lib/format";
import { baseName, isInside, isWithin, needsNormalizing, nfc, parentPath, triggerDownload } from "@/lib/paths";
import { run } from "@/lib/run";
import { randomId } from "@/lib/utils";
import { useClipboardStore, type FileRef } from "@/stores/clipboard";
import { chooseAction, promptText } from "@/stores/dialogs";
import { toast } from "@/stores/toast";
import { hideLeaving, leavingSettled, showLeaving } from "@/stores/leaving";
import { followTask } from "@/features/tasks/taskToast";
import { isActiveTask } from "@/features/tasks/taskUtils";
import { useWorkspaceStore } from "@/stores/workspace";
import { fileViews } from "./fileLayout";
import { askNameInline, canRenameInline, endRename } from "./inlineRename";
import { resolveConflicts } from "./TransferConflicts";
import type { FileItem, FileTask, Root, TrashItem } from "@/types/kago";
import { t } from "@/lib/i18n";

/*
 * File operations that need no window of their own: the sidebar and the keyboard shortcuts start them directly, and
 * `useFileActions` binds them to a window. `scope` is the window a prompt or dialog they open belongs to.
 */

/**
 * `leaving` are hidden from their folders before the task is asked for: a quick one is over before its id is back,
 * and hiding them only then would leave them hidden for good.
 */
export async function createTask(queryClient: QueryClient, body: Record<string, unknown>, leaving?: FileRef[]) {
  const asking = leaving && `asking:${randomId()}`;
  if (asking) hideLeaving(asking, leaving);
  let task: FileTask;
  try {
    task = await apiTask("/api/tasks", { method: "POST", body: JSON.stringify(body) });
  } finally {
    if (asking) showLeaving(asking);
  }
  // Its end may have been heard before this answer: finished, what it carried is taken out of the listings that kept it.
  if (leaving && leavingSettled(task.id)) dropLeft(queryClient, leaving);
  if (leaving) hideLeaving(task.id, leaving);
  await queryClient.invalidateQueries({ queryKey: keys.tasks() });
  return task;
}

const isInFolder = (source: FileRef, folder: FileRef) => source.rootSlug === folder.rootSlug && parentPath(source.path) === folder.path;

/**
 * Leaves out whatever is inside another of the items. A selection can hold a folder and what is in it, when the folder
 * is open in place; acting on both would do everything inside twice.
 */
export const outermost = <T extends { path: string; rootSlug?: string }>(items: T[]) =>
  items.filter((item) => !items.some((other) => other.rootSlug === item.rootSlug && isInside(item.path, other.path)));

/** The deepest folder that holds every one of the paths. */
export function commonFolder(paths: string[]) {
  let folder = parentPath(paths[0] ?? "/");
  while (folder !== "/" && !paths.every((path) => isInside(path, folder))) folder = parentPath(folder);
  return folder;
}

/**
 * The sources that can be put into a folder: no folder goes into itself or one inside it. One dropped onto itself
 * among others is left out quietly, as the place the rest are going; one that holds the folder is said to be refused.
 */
export function placeable(sources: FileRef[], destination: FileRef) {
  const holds = (source: FileRef) => source.rootSlug === destination.rootSlug && isWithin(destination.path, source.path);
  if (sources.some((source) => holds(source) && source.path !== destination.path)) toast(t("A folder can’t be put inside itself"), "error");
  return sources.filter((source) => !holds(source));
}

/**
 * Items that have left where they were, for the Trash or another folder. They are no longer there to paste or act on,
 * so the clipboard and every window's and tab's selection let go of them and of what is inside them.
 */
function letGo(refs: FileRef[]) {
  const gone = (item: FileRef) => refs.some((ref) => ref.rootSlug === item.rootSlug && isWithin(item.path, ref.path));
  useClipboardStore.setState(({ clip }) => {
    if (!clip?.items.some(gone)) return { clip };
    const items = clip.items.filter((item) => !gone(item));
    return { clip: items.length > 0 ? { ...clip, items } : null };
  });
  useWorkspaceStore.getState().deselect(refs);
}

/** Copies or moves the sources into a folder, asking first about each name the folder already has. Resolves to the task, once there is one. */
export function transferFiles(queryClient: QueryClient, type: "copy" | "move", sources: FileRef[], destination: FileRef, scope: string | null = null) {
  return run(async () => {
    const placed = placeable(outermost(sources), destination);
    if (placed.length === 0) return;
    const conflicts = await resolveConflicts(type, placed, destination, scope);
    if (!conflicts) return;
    const carried = placed.filter((source) => conflicts[baseName(source.path)] !== "skip");
    if (carried.length === 0) return;
    const task = await createTask(queryClient, { type, sources: carried, destination, options: { conflicts } }, type === "move" ? carried : undefined);
    if (type === "move") {
      // A window inside a moved folder goes along with it, unless it is kept beside a namesake under a name not known yet.
      for (const source of carried) {
        if (conflicts[baseName(source.path)] === "keep") continue;
        const name = source.path.slice(source.path.lastIndexOf("/") + 1);
        useWorkspaceStore.getState().followFolder(source, { rootSlug: destination.rootSlug, path: `${destination.path === "/" ? "" : destination.path}/${name}` });
      }
      letGo(carried);
    }
    followTask(task);
    return task;
  });
}

export function setClipboard(mode: "copy" | "cut", picked: FileRef[]) {
  const items = outermost(picked);
  if (items.length === 0) return;
  useClipboardStore.setState({ clip: { mode, items } });
  toast(mode === "copy" ? t("Copied {count} item | Copied {count} items", { count: items.length }) : t("Cut {count} item | Cut {count} items", { count: items.length }));
}

export async function pasteClipboard(queryClient: QueryClient, destination: FileRef, scope: string | null = null) {
  const clip = useClipboardStore.getState().clip;
  if (!clip) return;
  if (clip.mode === "copy") {
    await transferFiles(queryClient, "copy", clip.items, destination, scope);
    return;
  }
  // Cut items that already live here have nowhere to go.
  const sources = clip.items.filter((item) => !isInFolder(item, destination));
  // They stay on the clipboard until they are on their way, so a paste called off or refused can be made again.
  if (sources.length > 0 && (await transferFiles(queryClient, "move", sources, destination, scope))) useClipboardStore.setState({ clip: null });
}

/** Asks for a name and makes a folder of it inside `folder`. Resolves to whether one was made. */
export function newFolderIn(queryClient: QueryClient, folder: FileRef, scope: string | null = null) {
  return run(async () => {
    const name = nfc((await promptText({ window: scope, title: t("New folder"), defaultValue: t("untitled folder"), confirmLabel: t("Create") })) ?? "");
    if (!name) return null;
    const made = await api<{ path: string }>("/api/fs/mkdir", { method: "POST", body: JSON.stringify({ rootSlug: folder.rootSlug, path: folder.path, name }) });
    await queryClient.invalidateQueries({ queryKey: keys.fs.list(folder.rootSlug, folder.path) });
    if (scope) selectNew(scope, made.path);
    return made.path;
  }, t("Couldn’t create the folder"));
}

/** Selects something just made, once the window lists it, and scrolls to it. A window showing another folder is left alone. */
function selectNew(windowId: string, path: string) {
  // The listing has come, but the window has yet to draw it.
  requestAnimationFrame(() => {
    const view = fileViews.get(windowId);
    const index = view?.items.findIndex((item) => item.path === path) ?? -1;
    if (index === -1) return;
    useWorkspaceStore.getState().selectItems(windowId, [path]);
    view!.reveal(index);
  });
}

/**
 * Asks for another name for an item: where it stands in the list when `inline` and the window lists it, in a dialog
 * otherwise. `onRenamed` hears where it is now before any listing is asked for again. */
export function renameFile(queryClient: QueryClient, item: FileRef & { name: string; kind?: FileItem["kind"] }, onRenamed?: (path: string) => void, scope: string | null = null, inline = false) {
  return run(async () => {
    // A file's name is selected without its extension, so typing over it keeps the type; a dotfile's whole name is its name.
    const dot = item.name.lastIndexOf(".");
    const selectEnd = item.kind === "file" && dot > 0 ? dot : undefined;
    const rename = (name: string) => api<{ path: string }>("/api/fs/rename", { method: "POST", body: JSON.stringify({ rootSlug: item.rootSlug, path: item.path, name }) });
    if (inline && scope && canRenameInline(scope, item.path)) {
      let typed = item.name;
      try {
        for (;;) {
          const name = nfc((await askNameInline(scope, item.path, typed, selectEnd)) ?? "");
          // Confirming the unchanged name still goes through for an NFD file, which rewrites it as NFC.
          if (!name || (name === item.name && !needsNormalizing(item.path))) return;
          try {
            return await followRename(await rename(name));
          } catch (error) {
            // A name that is taken or not allowed is given back to be put right, not lost.
            toast(errorMessage(error, t("Couldn’t rename")), "error");
            typed = name;
          }
        }
      } finally {
        endRename(item.path);
      }
    }
    const name = nfc((await promptText({ window: scope, title: t("Rename"), defaultValue: item.name, selectEnd, confirmLabel: t("Rename") })) ?? "");
    if (!name || (name === item.name && !needsNormalizing(item.path))) return;
    await followRename(await rename(name));
  }, t("Couldn’t rename"));

  async function followRename(renamed: { path: string }) {
    // Every window showing a renamed folder, or one inside it, follows it to its new name.
    useWorkspaceStore.getState().followFolder(item, { rootSlug: item.rootSlug, path: renamed.path });
    onRenamed?.(renamed.path);
    // The item may sit in a folder opened in place rather than in the window's own.
    await queryClient.invalidateQueries({ queryKey: keys.fs.list(item.rootSlug, parentPath(item.path)), exact: true }, { cancelRefetch: false });
  }
}

/** Past this much to copy, moving to the Trash is slow enough to ask whether it is wanted at all. */
const SLOW_TRASH_BYTES = 1024 ** 3;

/**
 * Puts back what a trash task moved. The task records each item in the Trash as it goes and says nothing of which, so
 * once it is over they are found there by the place they came from, among what was thrown away since it began.
 */
async function undoTrash(queryClient: QueryClient, sources: FileRef[], task: FileTask) {
  let current = task;
  while (isActiveTask(current)) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    current = await apiTask(`/api/tasks/${task.id}`);
  }
  const [roots, trashed] = await Promise.all([api<Root[]>("/api/roots"), api<TrashItem[]>("/api/trash")]);
  const found: TrashItem[] = [];
  for (const source of sources) {
    const rootId = roots.find((root) => root.slug === source.rootSlug)?.id;
    const match = trashed.find((item) => item.original_root_id === rootId && nfc(item.original_path) === nfc(source.path) && item.deleted_at >= task.created_at);
    if (match) found.push(match);
  }
  if (found.length === 0) throw new Error(t("Nothing to put back"));
  for (const item of found) followTask(await apiTask(`/api/trash/${item.id}/restore`, { method: "POST" }));
  await invalidateKeys(queryClient, [keys.trash(), keys.tasks()]);
}

/** Resolves to the task moving them, or to nothing when it could not be started. */
export function trashFiles(queryClient: QueryClient, picked: FileRef[], scope: string | null = null) {
  const sources = outermost(picked);
  return run(async () => {
    // The Trash of a location is on its own disk, and getting there is a rename. Only what has to be copied to it takes time.
    const { copyBytes } = await api<{ copyBytes: number }>("/api/trash/cost", { method: "POST", body: JSON.stringify({ sources }) });
    let type = "delete_to_trash";
    if (copyBytes >= SLOW_TRASH_BYTES) {
      const choice = await chooseAction({
        window: scope,
        title: t("Moving this to the Trash will take a while"),
        description: t("The Trash is on another disk, so {size} has to be copied there first. Deleting right away is instant, but can’t be undone.", { size: formatSize(copyBytes) }),
        confirmLabel: t("Move to Trash"),
        alternative: { label: t("Delete right away"), destructive: true }
      });
      if (!choice) return;
      if (choice === "alternative") type = "delete";
    }
    // The server moves them in the background; here they are gone at once.
    const task = await createTask(queryClient, { type, sources }, sources);
    letGo(sources);
    if (type === "delete") toast(t("Deleted {count} item | Deleted {count} items", { count: sources.length }));
    else
      toast(t("Moved {count} item to Trash | Moved {count} items to Trash", { count: sources.length }), "info", {
        action: { label: t("Undo"), run: () => void run(() => undoTrash(queryClient, sources, task), t("Couldn’t undo")) }
      });
    return task;
  });
}

/** A single file downloads as itself; folders and multi-selections as one zip the server writes while it downloads. */
export function downloadFiles(rootSlug: string, picked: Array<Pick<FileItem, "path" | "kind">>) {
  const items = outermost(picked);
  const [first] = items;
  if (!first) return;
  triggerDownload(items.length === 1 && first.kind === "file" ? downloadUrl(rootSlug, first.path) : zipDownloadUrl(rootSlug, items.map((item) => item.path)));
}
