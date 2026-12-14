import { nfc } from "./paths";

/** What one upload carries: folders to create (parents first) and files with the folder they go into, both relative to the destination. */
export type UploadTree = {
  dirs: string[];
  files: Array<{ file: File; dir: string }>;
};

/**
 * What Finder, Explorer and NAS software litter folders with; they are never what the user meant to upload, and
 * the server lists a folder without them. Kept in step with `system-files.ts` there.
 */
const systemNames = new Set([
  ".ds_store",
  ".appledouble",
  ".lsoverride",
  ".spotlight-v100",
  ".trashes",
  ".fseventsd",
  ".temporaryitems",
  ".documentrevisions-v100",
  ".volumeicon.icns",
  ".apdisk",
  ".com.apple.timemachine.donotpresent",
  "icon\r",
  "thumbs.db",
  "ehthumbs.db",
  "ehthumbs_vista.db",
  "desktop.ini",
  "$recycle.bin",
  "system volume information",
  "@eadir",
  ".@__thumb"
]);

const isSystemFile = (name: string) => name.startsWith("._") || systemNames.has(name.toLowerCase());

const joinRelative = (dir: string, name: string) => (dir ? `${dir}/${nfc(name)}` : nfc(name));

/**
 * An upload before it has been read: what is at its top is known at once, so it can be shown where it lands, while
 * reading the whole of a dropped folder may take a while. `read` reports how many items it has found as it goes.
 */
export type UploadSource = {
  top: Array<{ name: string; kind: "file" | "folder" }>;
  read: (found: (count: number) => void) => Promise<UploadTree>;
};

/** A tree that is already read, as a source. */
export function readSource(tree: UploadTree): UploadSource {
  const folders = [...new Set(tree.dirs.map((dir) => dir.split("/")[0]!))].map((name) => ({ name, kind: "folder" as const }));
  const files = tree.files.filter((entry) => !entry.dir).map(({ file }) => ({ name: nfc(file.name), kind: "file" as const }));
  return { top: [...folders, ...files], read: async () => tree };
}

export const flatTree = (files: File[]): UploadTree => ({ dirs: [], files: files.map((file) => ({ file, dir: "" })) });

/** Files picked through a `webkitdirectory` input, which only reports each file's relative path. */
export function pickedFolderTree(files: File[]): UploadTree {
  const dirs = new Set<string>();
  const tree: UploadTree = { dirs: [], files: [] };
  for (const file of files) {
    if (isSystemFile(file.name)) continue;
    const parts = file.webkitRelativePath.split("/").slice(0, -1).map(nfc);
    for (let depth = 1; depth <= parts.length; depth++) dirs.add(parts.slice(0, depth).join("/"));
    tree.files.push({ file, dir: parts.join("/") });
  }
  // A parent is always a prefix of its children, so sorting puts it first.
  tree.dirs = [...dirs].sort();
  return tree;
}

const readFile = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));

async function readChildren(entry: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = entry.createReader();
  const children: FileSystemEntry[] = [];
  // readEntries hands out the listing in chunks and signals the end with an empty one.
  for (;;) {
    const chunk = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (chunk.length === 0) return children;
    children.push(...chunk);
  }
}

async function walk(entry: FileSystemEntry, dir: string, tree: UploadTree, found: () => void): Promise<void> {
  if (isSystemFile(entry.name)) return;
  found();
  if (entry.isFile) {
    tree.files.push({ file: await readFile(entry as FileSystemFileEntry), dir });
    return;
  }
  const path = joinRelative(dir, entry.name);
  tree.dirs.push(path);
  for (const child of await readChildren(entry as FileSystemDirectoryEntry)) await walk(child, path, tree, found);
}

/**
 * Reads a drop of files and folders. A dropped folder shows up in `dataTransfer.files` as an unreadable
 * File, so folders are walked through their entries instead. Returns null when the drop carries no files.
 */
export function droppedTree(dataTransfer: DataTransfer): UploadSource | null {
  if (dataTransfer.files.length === 0) return null;
  // The entries are only reachable while the drop event is being dispatched, so collect them before any await.
  const entries = Array.from(dataTransfer.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.() ?? null);
  if (entries.length === 0 || entries.includes(null)) return readSource(flatTree(Array.from(dataTransfer.files)));
  return {
    top: entries.filter((entry) => !isSystemFile(entry!.name)).map((entry) => ({ name: nfc(entry!.name), kind: entry!.isFile ? "file" : "folder" })),
    async read(found) {
      const tree: UploadTree = { dirs: [], files: [] };
      let count = 0;
      let said = 0;
      const tick = () => {
        count += 1;
        // Told a few times a second at most: a folder of thousands is read faster than it can be redrawn.
        const now = performance.now();
        if (now - said > 200) {
          said = now;
          found(count);
        }
      };
      for (const entry of entries) await walk(entry!, "", tree, tick);
      found(count);
      return tree;
    }
  };
}
