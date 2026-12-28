import fs, { constants as fsConstants } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { promisify } from "node:util";
import { AppError, errnoIs } from "../lib/errors.js";
import { readFileTags, writeFileTags, type FileTag } from "../lib/file-tags.js";
import { isSafeLogicalSegment, nfc } from "../lib/filename.js";
import { isSystemFile } from "../lib/system-files.js";
import type { FolderEntry } from "../lib/tree-ops.js";
import type { ZipEntry } from "../lib/zip-stream.js";
import { isRemote, type RemoteStorage } from "../storage/remote-storage.js";
import { isLocalTrash, type SafePath } from "./path.service.js";
import type { Root } from "./types.js";

/** What Kago needs to know of a file wherever it is kept. Satisfied by `fs.Stats`. */
export type FileStat = { size: number; mtimeMs: number; mtime: Date; isFile(): boolean; isDirectory(): boolean };

/** A file's bytes, whole or in part, from wherever they are kept. */
export type FileSource = { size: number; mtimeMs: number; open(range?: { start: number; end: number }): Readable | Promise<Readable> };

export const localSource = (absolutePath: string, stat: { size: number; mtimeMs: number }): FileSource => ({
  size: stat.size,
  mtimeMs: stat.mtimeMs,
  open: (range) => openLocalFile(absolutePath, range)
});

/** Something `walk` found: where it is under the folder walked, by its names as stored. A folder holds 0 bytes. */
export type WalkedEntry = { path: string; directory: boolean; size: number; mtimeMs: number };

/** An entry of an archive of what a location holds, with the path in the location it is read from. */
export type SourcedZipEntry = ZipEntry & { logicalPath: string };

/** What a folder holds, to be looked up by name: as it reads, or in any case. */
export class FolderNames {
  private readonly byName = new Map<string, FolderEntry>();
  private readonly byAnyCase = new Map<string, FolderEntry>();

  constructor(readonly entries: FolderEntry[]) {
    for (const entry of entries) {
      this.byName.set(nfc(entry.name), entry);
      this.byAnyCase.set(nfc(entry.name).toLowerCase(), entry);
    }
  }

  named = (name: string): FolderEntry | null => this.byName.get(nfc(name)) ?? null;
  namedInAnyCase = (name: string): FolderEntry | null => this.byAnyCase.get(nfc(name).toLowerCase()) ?? null;
}

/**
 * The few things done alike to a file on disk and to one in a remote location.
 * What only the one or the other can do stays with the service that does it.
 */
export class StorageService {
  constructor(readonly remote: RemoteStorage) {}

  async stat(safe: SafePath): Promise<FileStat> {
    if (!isRemote(safe.root)) return fsp.stat(safe.absolutePath);
    const entry = safe.entry ?? (await this.remote.stat(safe.root, safe.logicalPath));
    if (!entry) throw new AppError(404, "Path not found", "PATH_NOT_FOUND");
    return { size: entry.size, mtimeMs: entry.mtimeMs, mtime: new Date(entry.mtimeMs), isFile: () => !entry.directory, isDirectory: () => entry.directory };
  }

  /** Whether the path is a remote location itself or one of its server's own shares, which Kago cannot add to, rename or remove. On disk nothing is. */
  isFixed(root: Root, logicalPath: string): boolean {
    return isRemote(root) && this.remote.isFixed(root, logicalPath);
  }

  /** The file's own name, as it is stored. */
  name(safe: SafePath): string {
    return isRemote(safe.root) ? path.posix.basename(safe.logicalPath) : path.basename(safe.absolutePath);
  }

  /**
   * What an archive calls the file or folder at its top. The top of a location goes by the location's name, as the
   * interface shows it and since a remote's has none of its own; that name is free text, so it is made one safe name.
   */
  archiveName(safe: SafePath): string {
    if (safe.logicalPath !== "/") return this.displayName(safe);
    const name = this.displayName(safe).replace(/[/\\\0]/g, "_");
    return isSafeLogicalSegment(name) ? name : "_";
  }

  /** What the interface calls the file or folder: the top of a location goes by the location's name, as everywhere else. */
  displayName(safe: SafePath): string {
    return nfc(safe.logicalPath === "/" ? safe.root.name : this.name(safe));
  }

  source(safe: SafePath, stat: { size: number; mtimeMs: number }): FileSource {
    if (!isRemote(safe.root)) return localSource(safe.absolutePath, stat);
    return { size: stat.size, mtimeMs: stat.mtimeMs, open: (range) => this.remote.open(safe.root, safe.logicalPath, range) };
  }

  /** A path on the server's disk holding the file: its own, or that of a copy fetched from the remote. */
  async localFile(safe: SafePath, stat: { size: number; mtimeMs: number }): Promise<string> {
    return isRemote(safe.root) ? this.remote.localCopy(safe.root, safe.logicalPath, stat) : safe.absolutePath;
  }

  /** What ffmpeg is given to read the file from: its path, or an address it can fetch and seek in. */
  mediaInput(safe: SafePath): string {
    return isRemote(safe.root) ? this.remote.inputUrl(safe.root, safe.logicalPath) : safe.absolutePath;
  }

  /** The names in a folder, as they are stored. */
  async names(safe: SafePath): Promise<string[]> {
    if (!isRemote(safe.root)) return fsp.readdir(safe.absolutePath);
    return (await this.remote.list(safe.root, safe.logicalPath)).map((entry) => entry.name);
  }

  /** What is in a folder, by the names as they are stored. */
  async entries(safe: SafePath): Promise<FolderEntry[]> {
    if (isRemote(safe.root)) return (await this.remote.list(safe.root, safe.logicalPath)).map(({ name, directory }) => ({ name, directory }));
    return (await fsp.readdir(safe.absolutePath, { withFileTypes: true })).map((entry) => ({ name: entry.name, directory: entry.isDirectory() }));
  }

  /**
   * The entry of a folder that has the name already, as it is spelled there: one that reads the same, or, where the
   * volume does not mind the case, one that differs in nothing else. Whether it minds only the volume can tell, so it
   * is asked for the name, and only when there is such an entry.
   */
  async occupant(folder: SafePath, name: string, names: FolderNames): Promise<FolderEntry | null> {
    const exact = names.named(name);
    if (exact) return exact;
    const recased = names.namedInAnyCase(name);
    return recased && (await this.holds(folder, name)) ? recased : null;
  }

  /** Whether a folder answers to a name, however it is spelled there. An empty folder of a remote may not be told of: nothing is lost by taking its place. */
  async holds(folder: SafePath, name: string): Promise<boolean> {
    if (!isRemote(folder.root)) return (await fsp.lstat(path.join(folder.absolutePath, name)).catch(() => null)) !== null;
    const logicalPath = path.posix.join(folder.logicalPath, name);
    if (await this.remote.stat(folder.root, logicalPath)) return true;
    // rclone finds a folder by looking for its name, to the letter, in the folder above; asked what is in it, the remote itself answers.
    return this.remote.list(folder.root, logicalPath).then(
      (inside) => inside.length > 0,
      (error: unknown) => {
        if (error instanceof AppError && error.code === "PATH_NOT_FOUND") return false;
        throw error;
      }
    );
  }

  /**
   * Whether a volume takes two spellings of a name for one, tried on what a folder holds; null where nothing in it
   * can tell, as a name of digits has one spelling only, and a remote may not say that an empty folder is there.
   */
  async ignoresCase(folder: SafePath): Promise<boolean | null> {
    const entries = await this.entries(folder);
    const names = new Set(entries.map((entry) => entry.name));
    let tried = 0;
    for (const { name, directory } of entries.sort((a, b) => Number(a.directory) - Number(b.directory))) {
      const swapped = name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase();
      if (names.has(swapped)) continue;
      if (await this.holds(folder, swapped)) return true;
      if (!directory) return false;
      if ((tried += 1) === 5) break;
    }
    return null;
  }

  /** The tags kept on each of some files and folders; none where the location keeps no tags. Never throws. */
  async tags(items: SafePath[]): Promise<FileTag[][]> {
    // Asked once for each folder they are in.
    const byFolder = new Map<string, SafePath[]>();
    for (const item of items) {
      const key = isRemote(item.root) ? `${item.root.id}\n${path.posix.dirname(item.logicalPath)}` : path.dirname(item.absolutePath);
      const inside = byFolder.get(key);
      if (inside) inside.push(item);
      else byFolder.set(key, [item]);
    }
    const found = new Map<SafePath, FileTag[]>();
    for (const inside of byFolder.values()) {
      const first = inside[0]!;
      const names = inside.map((item) => this.name(item));
      const tags = await (isRemote(first.root)
        ? this.remote.fileTags(first.root, path.posix.dirname(first.logicalPath), names)
        : readFileTags(path.dirname(first.absolutePath), names)
      ).catch(() => new Map<string, FileTag[]>());
      inside.forEach((item, index) => found.set(item, tags.get(names[index]!) ?? []));
    }
    return items.map((item) => found.get(item) ?? []);
  }

  /** Gives what lies at `name` in `folder` the tags of what it was made from. Never throws: a location that keeps no tags leaves it without. */
  async giveTags(folder: SafePath, name: string, tags: FileTag[]): Promise<void> {
    if (tags.length === 0) return;
    try {
      if (isRemote(folder.root)) await this.remote.setFileTags(folder.root, path.posix.join(folder.logicalPath, name), tags);
      else await writeFileTags(folder.absolutePath, name, tags, await fsp.realpath(folder.root.base_path));
    } catch {
      // Not a reason for the copy itself to fail.
    }
  }

  /** Refuses a new name that something in the folder has already; see `occupant`. */
  async assertNameAvailable(folder: SafePath, name: string, ignore?: string): Promise<void> {
    if (await this.occupant(folder, name, new FolderNames((await this.entries(folder)).filter((entry) => entry.name !== ignore)))) {
      throw new AppError(409, "Target already exists", "TARGET_EXISTS");
    }
  }

  /**
   * Everything under a folder, parents before what they hold, one at a time as it is found. Never follows a symlink,
   * leaves out what is neither a file nor a folder, and never goes into the trash; `skip` passes over a name and
   * all it holds. On disk each folder is read in name order, and what has gone by the time it is looked at is not
   * in it. A remote answers for the whole folder at once.
   */
  async *walk(folder: SafePath, skip: (name: string) => boolean = () => false): AsyncGenerator<WalkedEntry> {
    if (isRemote(folder.root)) {
      for (const entry of await this.remote.walk(folder.root, folder.logicalPath)) {
        if (!entry.path.split("/").some(skip)) yield { path: entry.path, directory: entry.directory, size: entry.size, mtimeMs: entry.mtimeMs };
      }
      return;
    }
    async function* visit(absolutePath: string, relative: string): AsyncGenerator<WalkedEntry> {
      for (const name of (await fsp.readdir(absolutePath)).sort()) {
        const inside = relative ? `${relative}/${name}` : name;
        // The trash is at the top of the location, so only what is directly in the folder walked can be it.
        if (skip(name) || (!relative && isLocalTrash(path.posix.join(folder.logicalPath, name)))) continue;
        const stat = await fsp.lstat(path.join(absolutePath, name)).catch(() => null);
        if (!stat?.isFile() && !stat?.isDirectory()) continue;
        yield { path: inside, directory: stat.isDirectory(), size: stat.isDirectory() ? 0 : stat.size, mtimeMs: stat.mtimeMs };
        if (stat.isDirectory()) yield* visit(path.join(absolutePath, name), inside);
      }
    }
    yield* visit(folder.absolutePath, "");
  }

  /**
   * A file or a folder and everything in it, as entries of an archive under `name`, each read only when the archive
   * comes to it. Symlinks, and anything whose name would climb out of the folder it is unpacked into, are left out;
   * `listedOnly` leaves out as well what a folder's listing does not show.
   */
  async *zipEntries(safe: SafePath, name: string, listedOnly = false): AsyncGenerator<SourcedZipEntry> {
    const remote = isRemote(safe.root);
    const stat = remote ? await this.stat(safe) : await fsp.lstat(safe.absolutePath);
    if (!stat.isFile() && !stat.isDirectory()) return;
    const open = (relative: string) => () => (remote ? this.remote.open(safe.root, path.posix.join(safe.logicalPath, relative)) : openLocalFile(path.join(safe.absolutePath, relative)));
    yield { name, logicalPath: safe.logicalPath, open: open(""), directory: stat.isDirectory(), size: stat.isDirectory() ? 0 : stat.size, mtime: new Date(stat.mtimeMs) };
    if (!stat.isDirectory()) return;
    // A name another system reads a separator in would climb out of the folder it is unpacked into.
    const skip = (segment: string) => !isSafeLogicalSegment(segment) || (listedOnly && isSystemFile(nfc(segment)));
    for await (const entry of this.walk(safe, skip)) {
      yield { name: `${name}/${nfc(entry.path)}`, logicalPath: path.posix.join(safe.logicalPath, entry.path), open: open(entry.path), directory: entry.directory, size: entry.size, mtime: new Date(entry.mtimeMs) };
    }
  }
}

/**
 * Opens a file on disk to be read, whole or in part, refusing what is not a file by the time it is opened: what was
 * looked at may have been swapped since for a symlink that leads out of the location, or for a pipe that would hold
 * the open until something wrote to it.
 */
async function openLocalFile(absolutePath: string, range?: { start: number; end: number }): Promise<Readable> {
  const notAFile = () => new AppError(403, "Symlink paths are not allowed", "SYMLINK_FORBIDDEN");
  // A descriptor rather than a FileHandle: an archive opens its files one after another, and a FileHandle's reads cost more each.
  const fd = await openFile(absolutePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)).catch((error: unknown) => {
    throw errnoIs(error, "ELOOP") ? notAFile() : error;
  });
  try {
    if (!(await fileStat(fd)).isFile()) throw notAFile();
  } catch (error) {
    fs.close(fd, () => undefined);
    throw error;
  }
  return fs.createReadStream("", { fd, ...range });
}

const openFile = promisify(fs.open);
const fileStat = promisify(fs.fstat);
