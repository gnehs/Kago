import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { keys, isListingKey } from "@/api/keys";
import { api, ApiError, apiLines, apiTask, serverMessage } from "@/api/client";
import { errorMessage } from "@/lib/format";
import { baseName, ensureZipName, joinLogicalPath, nfc, parentPath } from "@/lib/paths";
import { run } from "@/lib/run";
import type { UploadSource, UploadTree } from "@/lib/uploadTree";
import type { FileRef } from "@/stores/clipboard";
import { promptText } from "@/stores/dialogs";
import { toast } from "@/stores/toast";
import { followTask } from "@/features/tasks/taskToast";
import { isUploadCancelled, startUpload } from "@/stores/uploads";
import { folderTitle, useWorkspaceStore } from "@/stores/workspace";
import { startExtract } from "./ArchivePassword";
import { commonFolder, createTask, downloadFiles, newFolderIn, outermost, pasteClipboard, renameFile, setClipboard, transferFiles, trashFiles } from "./fileActions";
import { askConflicts, type Conflict, type ConflictChoices } from "./TransferConflicts";
import { MAX_BATCH_RENAME, promptBatchRename } from "./BatchRenameDialog";
import { promptDestination } from "./DestinationPrompt";
import { promptCompress } from "./CompressDialog";
import { promptConvert } from "@/features/convert/ConvertDialog";
import type { MediaKind } from "@/features/convert/convertSpec";
import type { FileItem, FileList, FileWindow } from "@/types/kago";
import { t } from "@/lib/i18n";

/** The server takes at most this many files per upload request. */
const uploadBatchSize = 20;

/** What a folder holds: its listing when one has been read whole, or else what the server says of it now. */
async function folderItems(queryClient: QueryClient, rootSlug: string, path: string): Promise<FileItem[]> {
  const listed = queryClient.getQueryData<FileList>(keys.fs.list(rootSlug, path));
  if (listed && !listed.partial) return listed.items;
  const items: FileItem[] = [];
  for await (const line of apiLines<{ items?: FileItem[]; error?: string; code?: string }>(`/api/fs/list?${new URLSearchParams({ rootSlug, path }).toString()}`)) {
    if (line.error) throw new ApiError(serverMessage(line.error), line.code ?? "REQUEST_FAILED", 500);
    if (line.items) items.push(...line.items);
  }
  return items;
}

/** Asks about each file and folder of an upload whose name the destination already has, the way a copy asks. */
async function askUploadConflicts(queryClient: QueryClient, tree: UploadTree, destination: FileRef, scope: string | null): Promise<ConflictChoices | null> {
  const there = new Map((await folderItems(queryClient, destination.rootSlug, destination.path)).map((item) => [nfc(item.name), item]));
  const arriving = [
    ...tree.dirs.filter((dir) => !dir.includes("/")).map((dir) => ({ name: nfc(dir), kind: "folder" as const, size: 0, mtime: 0 })),
    ...tree.files.filter((entry) => !entry.dir).map(({ file }) => ({ name: nfc(file.name), kind: "file" as const, size: file.size, mtime: file.lastModified }))
  ];
  const conflicts = arriving.flatMap((entry): Conflict[] => {
    const existing = there.get(entry.name);
    if (!existing) return [];
    const details = { kind: existing.kind, size: existing.kind === "folder" ? 0 : existing.size, mtime: existing.mtime };
    return [{ ...entry, rootSlug: destination.rootSlug, path: joinLogicalPath(destination.path, entry.name), existing: details, same: false }];
  });
  return conflicts.length === 0 ? {} : askConflicts("upload", conflicts, destination, scope);
}

/** Every file operation a window can start. Long-running ones only enqueue a server task. */
export function useFileActions(window: FileWindow) {
  const queryClient = useQueryClient();
  const refs = (paths: string[]): FileRef[] => paths.map((path) => ({ rootSlug: window.rootSlug, path }));
  const here = (path = window.logicalPath): FileRef => ({ rootSlug: window.rootSlug, path });
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.fs.list(window.rootSlug, window.logicalPath) });
  /** An upload can land in folders other windows are showing, so every listing of the root is refetched; searches are not. */
  const refreshRoot = (rootSlug = window.rootSlug) => queryClient.invalidateQueries({ queryKey: keys.fs.rootLists(rootSlug), predicate: (query) => isListingKey(query.queryKey) }, { cancelRefetch: false });
  const clearSelection = () => useWorkspaceStore.getState().selectItems(window.id, []);

  return {
    refresh,
    newFolder: (path = window.logicalPath) => newFolderIn(queryClient, here(path), window.id),
    /** Asks for a name, makes a folder of it beside the items, and moves them into it. */
    newFolderWith: (paths: string[]) =>
      run(async () => {
        const sources = outermost(refs(paths)).map((ref) => ref.path);
        if (sources.length === 0) return;
        // In one folder they cannot share a name; said before there is an empty folder to show for it.
        if (new Set(sources.map((path) => baseName(path))).size < sources.length) throw new Error(t("Multiple sources resolve to the same target"));
        // With folders opened in place the items may be in several, so the new one goes in the folder that holds them all.
        const parent = commonFolder(sources);
        const count = sources.length;
        const title = count > 1 ? t("New folder with {count} item | New folder with {count} items", { count }) : t("New folder with selection");
        const name = nfc((await promptText({ window: window.id, title, defaultValue: t("untitled folder"), confirmLabel: t("Create") })) ?? "");
        if (!name) return;
        const folder = await api<{ path: string }>("/api/fs/mkdir", { method: "POST", body: JSON.stringify({ rootSlug: window.rootSlug, path: parent, name }) });
        await refreshRoot();
        useWorkspaceStore.getState().selectItems(window.id, [folder.path]);
        await transferFiles(queryClient, "move", refs(sources), here(folder.path), window.id);
      }, t("Couldn’t create the folder")),
    /**
     * Shows the upload where it lands at once, reads what was dropped, asks about whatever the destination already
     * has the name of (as a copy asks), and then, in its turn behind the uploads before it, creates the tree's
     * folders and uploads its files folder by folder in batches the server accepts.
     */
    upload: (source: UploadSource, path = window.logicalPath, rootSlug = window.rootSlug) => {
      const job = startUpload({ destination: { rootSlug, path, name: folderTitle(rootSlug, path) }, items: source.top });
      return run(async () => {
        let tree: UploadTree;
        try {
          tree = await source.read(job.found);
        } catch (error) {
          job.discard();
          throw error;
        }
        if (job.cancelled) return;
        if (tree.files.length === 0 && tree.dirs.length === 0) return job.discard();
        const choices = await askUploadConflicts(queryClient, tree, { rootSlug, path }, window.id).catch((error: unknown) => {
          job.discard();
          throw error;
        });
        if (!choices || job.cancelled) return choices ? undefined : job.discard();
        const topOf = (dir: string) => dir.split("/")[0]!;
        const choiceOf = (dir: string) => choices[nfc(topOf(dir))];
        /** Where the folders at the top of the tree were made: a folder kept beside its namesake has a name of the server's choosing. */
        const placed = new Map<string, string>();
        const target = (dir: string) => {
          if (!dir) return path;
          const top = topOf(dir);
          return (placed.get(top) ?? `${path === "/" ? "" : path}/${top}`) + dir.slice(top.length);
        };
        const dirs = tree.dirs.filter((dir) => choiceOf(dir) !== "skip");
        const files = tree.files.filter(({ file, dir }) => (dir ? choiceOf(dir) : choices[nfc(file.name)]) !== "skip");
        if (files.length === 0 && dirs.length === 0) return job.discard();
        const byDir = new Map<string, File[]>();
        for (const { file, dir } of files) byDir.set(dir, [...(byDir.get(dir) ?? []), file]);
        const batches: Array<{ dir: string; files: File[]; bytes: number }> = [];
        for (const [dir, inDir] of byDir) {
          for (let start = 0; start < inDir.length; start += uploadBatchSize) {
            const batch = inDir.slice(start, start + uploadBatchSize);
            batches.push({ dir, files: batch, bytes: batch.reduce((sum, file) => sum + file.size, 0) });
          }
        }
        // What is at the top once the skipped are left out, and which of it each file, in the order they are sent, belongs to.
        const items: Array<{ name: string; kind: "file" | "folder" }> = [...new Set(dirs.map(topOf))].map((name) => ({ name, kind: "folder" }));
        const folderAt = new Map(items.map((item, index) => [item.name, index]));
        const planned = batches.flatMap((batch) =>
          batch.files.map((file) => {
            if (batch.dir) return { name: nfc(file.name), size: file.size, item: folderAt.get(topOf(batch.dir))! };
            items.push({ name: nfc(file.name), kind: "file" as const });
            return { name: nfc(file.name), size: file.size, item: items.length - 1 };
          })
        );
        job.plan({ items, files: planned, folders: dirs.length });
        /** Where a run stopped, so the next one goes on from there: what has gone across is not sent again, nor asked about again. */
        let dirsMade = 0;
        let batchesSent = 0;
        let sentBytes = 0;
        /** The batch that was in flight when a run failed. Some of its files may have arrived. */
        let interrupted = -1;

        const sendRemaining = async (send: <T>(path: string, form: FormData) => Promise<T>) => {
          for (; dirsMade < dirs.length; dirsMade++) {
            const dir = dirs[dirsMade]!;
            const top = dir === topOf(dir);
            const choice = choiceOf(dir);
            // A folder merged into its namesake has the folders inside it merged in turn.
            const conflict = choice?.startsWith("merge_") ? "merge" : top ? choice : undefined;
            const full = target(dir);
            const made = await api<{ path: string }>("/api/fs/mkdir", { method: "POST", body: JSON.stringify({ rootSlug, path: parentPath(full), name: full.slice(full.lastIndexOf("/") + 1), conflict }) });
            if (top) placed.set(dir, made.path);
          }
          for (; batchesSent < batches.length; batchesSent++) {
            const { dir, files: batch, bytes } = batches[batchesSent]!;
            const choice = dir ? choiceOf(dir) : undefined;
            // A file at the top meets its namesake as was chosen for it; one in a merged folder, as was chosen for the files both folders have.
            const conflicts: Record<string, string> = {};
            for (const file of batch) {
              const action = dir ? (choice?.startsWith("merge_") ? choice.slice("merge_".length) : undefined) : choices[nfc(file.name)];
              if (action) conflicts[nfc(file.name)] = action;
              // A file the interrupted batch got across has itself for a namesake now; leaving it be is right, and one that never arrived is not in conflict.
              // One to be kept beside its namesake is sent again either way: a second copy can be seen and removed, a missing file cannot.
              else if (batchesSent === interrupted) conflicts[nfc(file.name)] = "skip";
            }
            const form = new FormData();
            form.append("rootSlug", rootSlug);
            form.append("path", target(dir));
            if (Object.keys(conflicts).length > 0) form.append("conflicts", JSON.stringify(conflicts));
            for (const file of batch) form.append("file", file, nfc(file.name));
            await send("/api/fs/upload", form);
            sentBytes += bytes;
          }
        };

        const remaining = () => dirs.length - dirsMade + batches.slice(batchesSent).reduce((sum, batch) => sum + batch.files.length, 0);
        const attempt = async (): Promise<void> => {
          try {
            await job.run(sendRemaining, sentBytes);
          } catch (error) {
            interrupted = dirsMade < dirs.length ? -1 : batchesSent;
            // Whatever made it across before the failure is already on disk.
            await refreshRoot(rootSlug);
            if (isUploadCancelled(error)) return job.stop();
            const count = remaining();
            job.fail(errorMessage(error, t("Upload failed")), { remaining: count, run: () => void run(attempt, t("Upload failed")) });
            return;
          }
          // The files stay shown as on their way until the listing has them.
          await refreshRoot(rootSlug);
          job.finish();
        };
        await attempt();
      }, t("Upload failed"));
    },
    rename: (item: FileItem) => renameFile(queryClient, { rootSlug: window.rootSlug, path: item.path, name: item.name, kind: item.kind }, (path) => useWorkspaceStore.getState().selectItems(window.id, [path]), window.id, true),
    /** Asks for a pattern and names the items by it. What is beside each of them, in its own folder, has its name taken. */
    renameMany: (items: FileItem[]) =>
      run(async () => {
        if (items.length > MAX_BATCH_RENAME) throw new Error(t("At most {max} items can be renamed at once", { max: MAX_BATCH_RENAME }));
        const folders = [...new Set(items.map((item) => parentPath(item.path)))];
        const existing = (await Promise.all(folders.map((folder) => folderItems(queryClient, window.rootSlug, folder)))).flat().map((item) => item.path);
        const names = await promptBatchRename({ window: window.id, rootSlug: window.rootSlug, items, existing });
        if (!names) return;
        const renamed = await api<{ items: Array<{ from: string; path: string }> }>("/api/fs/rename-many", { method: "POST", body: JSON.stringify({ rootSlug: window.rootSlug, items: names }) });
        // They stay selected under their new names; the rest of the selection is where it was.
        const moved = new Map(renamed.items.map((item) => [item.from, item.path]));
        useWorkspaceStore.getState().selectItems(window.id, items.map((item) => moved.get(item.path) ?? item.path));
        for (const item of renamed.items) useWorkspaceStore.getState().followFolder({ rootSlug: window.rootSlug, path: item.from }, { rootSlug: window.rootSlug, path: item.path });
        await refreshRoot();
        toast(t("Renamed {count} item | Renamed {count} items", { count: names.length }));
      }, t("Couldn’t rename")),
    trash: async (paths: string[]) => {
      if (await trashFiles(queryClient, refs(paths), window.id)) clearSelection();
    },
    /** The archive goes in the folder the items are in, which with folders open in place may be below the window's own. */
    compress: (paths: string[]) =>
      run(async () => {
        const sources = outermost(refs(paths));
        if (sources.length === 0) return;
        const folder = commonFolder(sources.map((source) => source.path));
        const choice = await promptCompress({ window: window.id, title: t("Compress to zip"), defaultName: `${baseName(folder) || folderTitle(window.rootSlug, window.logicalPath) || "archive"}.zip` });
        if (!choice) return;
        followTask(await createTask(queryClient, { type: "compress", sources, destination: here(joinLogicalPath(folder, ensureZipName(choice.name))), options: choice.options }));
      }),
    /** Asks what to make of some media files of one kind and converts them into the folder they are in. */
    convert: (items: FileItem[], kind: MediaKind) =>
      run(async () => {
        const spec = await promptConvert({ window: window.id, kind, names: items.map((item) => nfc(item.name)) });
        if (!spec) return;
        const task = await apiTask("/api/convert", { method: "POST", body: JSON.stringify({ sources: refs(items.map((item) => item.path)), destination: here(commonFolder(items.map((item) => item.path))), spec }) });
        await queryClient.invalidateQueries({ queryKey: keys.tasks() });
        followTask(task);
      }, t("Couldn’t start the conversion")),
    extract: (paths: string[]) => run(() => startExtract(queryClient, { sources: refs(paths), destination: here(commonFolder(paths)) }, undefined, window.id)),
    download: (items: FileItem[]) => downloadFiles(window.rootSlug, items),
    addToShelf: (paths: string[]) =>
      run(async () => {
        const shelves = await api<Array<{ id: string }>>("/api/shelves");
        // The server keeps one shelf for every account, so none is only a listing that came back empty; make the one the shelf starts with.
        const shelfId = shelves[0]?.id ?? (await api<{ id: string }>("/api/shelves", { method: "POST", body: JSON.stringify({ name: "Default" }) })).id;
        await Promise.all(refs(paths).map((ref) => api(`/api/shelves/${shelfId}/items`, { method: "POST", body: JSON.stringify(ref) })));
        await queryClient.invalidateQueries({ queryKey: keys.shelves() });
        toast(t("Added to Shelf ({count})", { count: paths.length }));
      }, t("Couldn’t add to Shelf")),
    transfer: (type: "copy" | "move", sources: FileRef[], destination: FileRef = here()) => transferFiles(queryClient, type, sources, destination, window.id),
    /** Asks for a folder and moves or copies the items there. */
    sendTo: async (type: "copy" | "move", paths: string[]) => {
      const count = paths.length;
      const destination = await promptDestination({
        window: window.id,
        title: type === "move" ? t("Move {count} item to | Move {count} items to", { count }) : t("Copy {count} item to | Copy {count} items to", { count }),
        confirmLabel: type === "move" ? t("Move here") : t("Copy here"),
        from: here(commonFolder(paths)),
        leaves: type === "move" && new Set(paths.map(parentPath)).size === 1
      });
      if (destination) await transferFiles(queryClient, type, refs(paths), destination, window.id);
    },
    copy: (paths: string[]) => setClipboard("copy", refs(paths)),
    cut: (paths: string[]) => setClipboard("cut", refs(paths)),
    paste: (path = window.logicalPath) => pasteClipboard(queryClient, here(path), window.id)
  };
}

export type FileActions = ReturnType<typeof useFileActions>;
