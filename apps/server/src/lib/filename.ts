import fsp from "node:fs/promises";
import path from "node:path";
import { AppError, errnoIs } from "./errors.js";

/** Names Kago writes are always NFC; names it reads are left as they are on disk and only compared in NFC. */
export const nfc = (value: string) => value.normalize("NFC");

/** One name inside a folder, never a way out of it or a separator on any system the file may end up on. */
export function isSafeLogicalSegment(segment: string): boolean {
  return Boolean(segment) && segment !== "." && segment !== ".." && !segment.includes("\0") && !segment.includes("/") && !segment.includes("\\");
}

/** A path below some folder, split into safe names, or null when any part of it could climb out. */
export function safeRelativeZipPath(value: string): string[] | null {
  if (!value || value.includes("\0") || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) return null;
  const segments = value.split("/").filter(Boolean);
  if (segments.length === 0 || segments.some((segment) => !isSafeLogicalSegment(segment))) return null;
  return segments;
}

export const sameName = (a: string, b: string) => a === b || nfc(a) === nfc(b);

/** Whether a volume that ignores case could take the two for one name. */
export const sameNameIgnoringCase = (a: string, b: string) => nfc(a).toLowerCase() === nfc(b).toLowerCase();

/** A key names share that a volume could take for one. It ends in upper case, which writes out letters such as ß the way such a volume does. */
export const foldName = (value: string) => nfc(nfc(value).toLowerCase().toUpperCase());

/**
 * Whether two paths on disk lead to one and the same entry, be it under another spelling of its name or through a
 * folder mounted twice. The inode alone does not tell, as hard links share one; so the name and the folder have to
 * agree as well. It is read whole: network and union mounts use more digits of it than a number holds.
 */
export async function isSameEntry(a: string, b: string): Promise<boolean> {
  if (foldName(path.basename(a)) !== foldName(path.basename(b)) || !(await sameInode(fsp.lstat, a, b))) return false;
  return path.dirname(a) === path.dirname(b) || sameInode(fsp.stat, path.dirname(a), path.dirname(b));
}

async function sameInode(ask: typeof fsp.stat, a: string, b: string): Promise<boolean> {
  const [one, other] = await Promise.all([a, b].map((target) => ask(target, { bigint: true }).catch(() => null)));
  return Boolean(one && other && one.dev === other.dev && one.ino === other.ino);
}

/** Plain ASCII but for `;`, `K` and the backtick, each of which another character reads the same as once normalised. */
const ONE_SPELLING = /^[ -:<-JL-_a-~]+$/;

const isMissing = (target: string) =>
  fsp.lstat(target).then(
    () => false,
    (error: unknown) => errnoIs(error, "ENOENT")
  );

/**
 * Rejects a new name when the folder already holds an entry that reads the same once normalised
 * (e.g. an NFD "が.txt" next to a new NFC "が.txt"), which a normalisation-sensitive filesystem would happily store twice.
 * `ignore` is the on-disk name of the entry being renamed, which may keep its own slot.
 */
export async function assertNameAvailable(directory: string, name: string, ignore?: string): Promise<void> {
  // A name with one spelling only is asked for by itself, which spares reading a folder of very many files.
  if (ONE_SPELLING.test(name) && (await isMissing(path.join(directory, name)))) return;
  const wanted = nfc(name);
  const entries = await fsp.readdir(directory);
  if (entries.some((entry) => entry !== ignore && (entry === name || nfc(entry) === wanted))) {
    throw new AppError(409, "Target already exists", "TARGET_EXISTS");
  }
}

/** The name with a number after it, before the extension of a file: the first one none of `names` reads the same as. */
export function keptName(names: string[], name: string, directory: boolean): string {
  // Names that differ only in case count as one, as a volume that does not mind it cannot hold both.
  const key = (value: string) => nfc(value).toLowerCase();
  const taken = new Set(names.map(key));
  const { name: stem, ext } = directory ? { name, ext: "" } : path.parse(name);
  for (let copy = 2; ; copy += 1) {
    const candidate = `${stem} ${copy}${ext}`;
    if (!taken.has(key(candidate))) return candidate;
  }
}
