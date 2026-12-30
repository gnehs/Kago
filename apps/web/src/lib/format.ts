import type { FileItem } from "../types/kago";
import { locale, t } from "./i18n";
import { suffixOf } from "./paths";

const sizeNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });

export function formatSize(size: number) {
  if (size < 1024) return `${sizeNumber.format(size)} B`;
  if (size < 1024 ** 2) return `${sizeNumber.format(size / 1024)} KB`;
  if (size < 1024 ** 3) return `${sizeNumber.format(size / 1024 ** 2)} MB`;
  return `${sizeNumber.format(size / 1024 ** 3)} GB`;
}

/** A size to the nearest whole unit, for a count that moves too fast for its decimals to be read. */
export function formatWholeSize(size: number) {
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 ** 2) return `${Math.round(size / 1024)} KB`;
  if (size < 1024 ** 3) return `${Math.round(size / 1024 ** 2)} MB`;
  return `${Math.round(size / 1024 ** 3)} GB`;
}

/** How far along a count is, to a tenth of a percent and rounded down, so it reads 100 only once all of it is done. */
export function formatPercent(value: number, max: number) {
  const percent = max > 0 ? Math.floor((value / max) * 1000) / 10 : 0;
  return percent >= 100 ? "100" : percent.toFixed(1);
}

/** Rounded so a countdown reads calmly: seconds under a minute, then minutes, then hours and minutes. */
export function formatDuration(seconds: number) {
  const total = Math.max(1, Math.round(seconds));
  if (total < 60) return t("{seconds}s", { seconds: total });
  if (total < 3600) return t("{minutes}m {seconds}s", { minutes: Math.floor(total / 60), seconds: total % 60 });
  return t("{hours}h {minutes}m", { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60) });
}

const dateFormat = new Intl.DateTimeFormat(locale, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** File mtimes are milliseconds; database timestamps are unix seconds. */
export const formatDate = (ms: number) => dateFormat.format(new Date(ms));
export const formatUnixDate = (seconds: number) => dateFormat.format(new Date(seconds * 1000));

const timeOfDayFormat = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" });
const dayYearFormat = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" });

/** The hour and minute of a database timestamp, for a day that is named somewhere else. */
export const formatUnixTime = (seconds: number) => timeOfDayFormat.format(new Date(seconds * 1000));

const dateTimeFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });
const clockFormat = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const time24Format = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** A database timestamp to the second, for a record that has to say exactly when. */
export const formatUnixDateTime = (seconds: number) => dateTimeFormat.format(new Date(seconds * 1000));
/** The hour and minute on a 24-hour clock, for a log whose rows are told apart by the minute and read down a column. */
export const formatUnixTime24 = (seconds: number) => time24Format.format(new Date(seconds * 1000));
/** The hour, minute and second of a database timestamp on a 24-hour clock, for rows of one day. */
export const formatUnixClock = (seconds: number) => clockFormat.format(new Date(seconds * 1000));

/** The day of a database timestamp without the time, with the year only where it is not this one. */
export const formatUnixDay = (seconds: number, nowSeconds = Date.now() / 1000) =>
  (new Date(seconds * 1000).getFullYear() === new Date(nowSeconds * 1000).getFullYear() ? dayFormat : dayYearFormat).format(new Date(seconds * 1000));

const timeFormat = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });

/**
 * When a file was changed, for a column read down: today and yesterday by name, the year only where it is not this
 * one, and the time only while it is recent enough to matter. The whole of it is `formatDate`.
 */
export function formatRecentDate(ms: number, now = Date.now()) {
  const date = new Date(ms);
  const today = new Date(now);
  const daysAgo = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days).toDateString() === date.toDateString();
  if (daysAgo(0)) return t("Today {time}", { time: timeFormat.format(date) });
  if (daysAgo(1)) return t("Yesterday {time}", { time: timeFormat.format(date) });
  return date.getFullYear() === today.getFullYear() ? `${dayFormat.format(date)} ${timeFormat.format(date)}` : dayYearFormat.format(date);
}

/** Files the video player takes; RealMedia has no `video/` type of its own. */
export const isVideoType = (type: string) => type.startsWith("video/") || type.startsWith("application/vnd.rn-realmedia");

// What a browser can show by itself. Anything else handed to it is not displayed but saved to disk.
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/avif", "image/bmp", "image/apng", "image/x-icon", "image/vnd.microsoft.icon"]);
const AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/x-aac", "audio/ogg", "audio/wav", "audio/wave", "audio/x-wav", "audio/flac", "audio/x-flac", "audio/webm"]);

export const isImageType = (type: string) => IMAGE_TYPES.has(type);

const HEIF_EXTENSIONS = new Set(["heic", "heif", "hif", "heics", "heifs"]);
const RAW_EXTENSIONS = new Set("3fr arw cr2 cr3 crw dcr dng erf fff iiq k25 kdc mef mos mrw nef nrw orf pef raf raw rw2 rwl sr2 srf srw x3f".split(" "));

export const isRawName = (name: string) => RAW_EXTENSIONS.has(suffixOf(name));
/** Pictures no browser decodes, which the server turns into JPEGs: HEIF from phones and cameras, and camera RAW. */
export const isConvertedImage = (item: Pick<FileItem, "kind" | "name">) => item.kind === "file" && (HEIF_EXTENSIONS.has(suffixOf(item.name)) || isRawName(item.name));
/** Pictures with a viewer: what the browser decodes, and what the server converts for it. */
export const isViewableImage = (item: FileItem) => item.kind === "file" && (isImageType(item.type) || isConvertedImage(item));
/** Anything that may carry shooting data. */
export const isPicture = (item: Pick<FileItem, "kind" | "type" | "name">) => item.kind === "file" && (item.type.startsWith("image/") || isConvertedImage(item));
export const isAudioType = (type: string) => AUDIO_TYPES.has(type);

// Music a browser does not decode but ffmpeg does. Much of it has no registered type, so the name is what tells.
const TRANSCODED_AUDIO = new Set("ape wma aif aiff aifc wv tta tak dsf dff mka mpc mp2 ac3 eac3 dts amr au ra caf spx".split(" "));

/** Music the player takes: what the browser plays by itself, and what the server re-encodes for it as it plays. */
export const isMusicFile = (item: Pick<FileItem, "kind" | "type" | "name">) =>
  item.kind === "file" && !hasTextName(item.name) && (item.type.startsWith("audio/") || TRANSCODED_AUDIO.has(suffixOf(item.name))) && !["mid", "midi"].includes(suffixOf(item.name));

/** A cue sheet: the list of tracks cut out of an album kept as one long file. It opens in the music player. */
export const isCueSheet = (item: Pick<FileItem, "kind" | "name">) => item.kind === "file" && suffixOf(item.name) === "cue";

/** The editor holds a file whole; the server refuses to save anything larger. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

const TEXT_TYPES = new Set(["application/json", "application/ld+json", "application/manifest+json", "application/xml", "application/javascript", "application/x-sh", "application/toml", "application/sql", "application/yaml", "application/x-httpd-php", "application/x-subrip"]);
const TEXT_EXTENSIONS = new Set(
  "txt md markdown log csv tsv json jsonc json5 ndjson yml yaml toml ini conf cfg env properties xml html htm css scss sass less js mjs cjs jsx ts mts cts tsx vue svelte astro py rb php java kt kts swift go rs c h cc cpp cxx hpp cs m mm sh bash zsh fish ps1 bat cmd sql lua pl r dart scala clj ex exs erl hs elm tf hcl nix gradle cmake diff patch srt ass ssa vtt lrc tex bib rst adoc proto graphql gql lock gitignore gitattributes editorconfig dockerignore npmrc".split(" ")
);
const TEXT_NAMES = new Set(["dockerfile", "makefile", "license", "readme", "changelog", "caddyfile", "gemfile", "rakefile", "procfile"]);

/**
 * Files the text editor opens. The name decides before the type does: `.ts` is registered as a video
 * container, and a TypeScript file is the one that fits in an editor.
 */
export function isTextFile(item: Pick<FileItem, "kind" | "type" | "name" | "size">) {
  if (item.kind !== "file" || item.size > MAX_TEXT_BYTES) return false;
  return hasTextName(item.name) || (!isVideoType(item.type) && (item.type.startsWith("text/") || TEXT_TYPES.has(item.type)));
}

/** True for a name that says text whatever the type registry makes of it. */
export function hasTextName(value: string) {
  const name = value.toLowerCase();
  return TEXT_EXTENSIONS.has(suffixOf(name)) || TEXT_NAMES.has(name) || name.startsWith(".env");
}

/** `.db` is a guess; the server checks the file's header before reading it as a database. */
export const isSqliteFile = (item: Pick<FileItem, "kind" | "type" | "name">) =>
  item.kind === "file" && (item.type === "application/vnd.sqlite3" || item.type === "application/x-sqlite3" || ["sqlite", "sqlite3", "db", "db3", "s3db", "sl3"].includes(suffixOf(item.name)));

/** Gaussian splat scenes. `.ply` is a guess, since a mesh is saved under the same name; the viewer reads the header before drawing it. */
export const isSplatFile = (item: Pick<FileItem, "kind" | "name">) => item.kind === "file" && ["ply", "sog", "splat"].includes(suffixOf(item.name));

export type OfficeKind = "document" | "sheet" | "slides";

const OFFICE_KINDS: Record<string, OfficeKind> = { docx: "document", xlsx: "sheet", xlsm: "sheet", xls: "sheet", ods: "sheet", pptx: "slides" };

/** Office files the browser can lay out itself. The old binary `.doc` and `.ppt` are not among them. */
export const officeKind = (item: Pick<FileItem, "kind" | "name">): OfficeKind | null => (item.kind === "file" ? OFFICE_KINDS[suffixOf(item.name)] ?? null : null);

export function kindLabel(item: Pick<FileItem, "kind" | "type" | "name">) {
  if (item.kind === "folder") return t("Folder");
  const type = item.type;
  if (isRawName(item.name)) return t("RAW image");
  if (type.startsWith("image/") || isConvertedImage(item)) return t("Image");
  if (type.startsWith("video/") && !hasTextName(item.name)) return t("Video");
  if (type.startsWith("audio/")) return t("Audio");
  if (type === "application/pdf") return t("PDF document");
  if (type.includes("zip") || type.includes("compressed") || type.includes("tar")) return t("Archive");
  if (type.startsWith("text/")) return t("Text document");
  if (type === "application/vnd.sqlite3" || type === "application/x-sqlite3") return t("SQLite database");
  const extension = suffixOf(item.name);
  return extension ? t("{extension} file", { extension: extension.toUpperCase() }) : t("File");
}

export const errorMessage = (error: unknown, fallback = t("Something went wrong")) => (error instanceof Error && error.message ? error.message : fallback);
