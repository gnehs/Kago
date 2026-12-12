import fs, { constants as fsConstants } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { promisify } from "node:util";
import { AppError, errnoIs } from "../lib/errors.js";
import { readFileTags, writeFileTags, type FileTag } from "../lib/file-tags.js";
import { isSafeLogicalSegment, nfc, safeRelativeZipPath, sameName } from "../lib/filename.js";
import { isSystemFile } from "../lib/system-files.js";
import type { ZipEntry } from "../lib/zip-stream.js";
import { isRemote, type RemoteStorage } from "../storage/remote-storage.js";
import { isLocalTrash, type SafePath } from "./path.service.js";

/** What Kago needs to know of a file wherever it is kept. Satisfied by `fs.Stats`. */
export type FileStat = { size: number; mtimeMs: number; mtime: Date; isFile(): boolean; isDirectory(): boolean };

/** A file's bytes, whole or in part, from wherever they are kept. */
export type FileSource = { size: number; mtimeMs: number; open(range?: { start: number; end: number }): Readable | Promise<Readable> };

export const localSource = (absolutePath: string, stat: { size: number; mtimeMs: number }): FileSource => ({
  size: stat.size,
  mtimeMs: stat.mtimeMs,
  open: (range) => fs.createReadStream(absolutePath, range)
});

/** An entry of an archive of what a location holds, with the path in the location it is read from. */
export type SourcedZipEntry = ZipEntry & { logicalPath: string };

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

  /** The file's own name, as it is stored. */
  name(safe: SafePath): string {
    return isRemote(safe.root) ? path.posix.basename(safe.logicalPath) : path.basename(safe.absolutePath);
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

  /** The tags kept on each of some files and folders; none where the location keeps no tags. Never throws. */
  async tags(items: SafePath[]): Promise<FileTag[][]> {
    // Asked once for each folder they are in.
    const byFolder = new Map<string, SafePath[]>();
    for (const item of items) {
      const key = isRemote(item.root) ? `${item.root.id}\n${path.posix.dirname(item.logicalPath)}` : path.dirname(item.absolutePath);
      byFolder.set(key, [...(byFolder.get(key) ?? []), item]);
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

  /** Refuses a new name that reads the same as one already in the folder; see `assertNameAvailable`. */
  async assertNameAvailable(folder: SafePath, name: string, ignore?: string): Promise<void> {
    if ((await this.names(folder)).some((entry) => entry !== ignore && sameName(entry, name))) {
      throw new AppError(409, "Target already exists", "TARGET_EXISTS");
    }
  }

  /**
   * A file or a folder and everything in it, as entries of an archive under `name`, each read only when the archive
   * comes to it. Symlinks, and anything whose name would climb out of the folder it is unpacked into, are left out;
   * `listedOnly` leaves out as well what a folder's listing does not show.
   */
  async *zipEntries(safe: SafePath, name: string, listedOnly = false): AsyncGenerator<SourcedZipEntry> {
    const shown = (segment: string) => !listedOnly || !isSystemFile(nfc(segment));
    if (isRemote(safe.root)) {
      const stat = await this.stat(safe);
      const open = (logicalPath: string) => () => this.remote.open(safe.root, logicalPath);
      yield { name, logicalPath: safe.logicalPath, open: open(safe.logicalPath), directory: stat.isDirectory(), size: stat.isDirectory() ? 0 : stat.size, mtime: stat.mtime };
      if (!stat.isDirectory()) return;
      for (const entry of await this.remote.walk(safe.root, safe.logicalPath)) {
        // A name another system reads a separator in would climb out of the folder it is unpacked into.
        const segments = safeRelativeZipPath(entry.path);
        if (!segments || !segments.every(shown)) continue;
        const logicalPath = path.posix.join(safe.logicalPath, entry.path);
        yield { name: `${name}/${nfc(entry.path)}`, logicalPath, open: open(logicalPath), directory: entry.directory, size: entry.size, mtime: new Date(entry.mtimeMs) };
      }
      return;
    }
    async function* walk(absolutePath: string, logicalPath: string, name: string): AsyncGenerator<SourcedZipEntry> {
      const stat = await fsp.lstat(absolutePath);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) return;
      yield { name, logicalPath, open: () => openLocalFile(absolutePath), directory: stat.isDirectory(), size: stat.isDirectory() ? 0 : stat.size, mtime: stat.mtime };
      if (!stat.isDirectory()) return;
      for (const child of (await fsp.readdir(absolutePath)).sort()) {
        const childPath = path.posix.join(logicalPath, child);
        if (!isSafeLogicalSegment(child) || !shown(child) || isLocalTrash(childPath)) continue;
        yield* walk(path.join(absolutePath, child), childPath, `${name}/${nfc(child)}`);
      }
    }
    yield* walk(safe.absolutePath, safe.logicalPath, name);
  }
}

/**
 * Opens a file on disk to be read, refusing what is not a file by the time it is opened: what was looked at may have
 * been swapped since for a symlink that leads out of the location, or for a pipe that would hold the open until
 * something wrote to it.
 */
async function openLocalFile(absolutePath: string): Promise<Readable> {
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
  return fs.createReadStream("", { fd });
}

const openFile = promisify(fs.open);
const fileStat = promisify(fs.fstat);
