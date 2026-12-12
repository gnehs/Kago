/** Names are shown, compared and sent in NFC; paths from the server keep their on-disk spelling and stay the identity. */
export const nfc = (value: string) => value.normalize("NFC");

export function parentPath(value: string) {
  const parts = value.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join("/")}` : "/";
}

/** True for anything inside the folder, however deep, but not for the folder itself. */
export const isInside = (path: string, folder: string) => (folder === "/" ? path !== "/" : path.startsWith(`${folder}/`));

/** True for the folder itself and for anything inside it. */
export const isWithin = (path: string, folder: string) => path === folder || isInside(path, folder);

const rawBaseName = (value: string) => value.split("/").filter(Boolean).at(-1) ?? "";

/** Display name of a path. */
export const baseName = (value: string) => nfc(rawBaseName(value));

/** The part of a name after its last dot, in lower case; empty for a name without one. A dotfile's name counts: `env` for `.env`. */
export function suffixOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** A name's extension, in lower case. A dotfile such as `.env` has none: its whole name is its stem. */
export const extensionOf = (name: string) => (name.lastIndexOf(".") > 0 ? suffixOf(name) : "");

/** A name without its extension; a dotfile's whole name. */
export function stemOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** A path as people read it: under the name of its location, not the location's slug. */
export const displayPath = (rootName: string, path: string) => `${rootName}${path === "/" ? "" : nfc(path)}`;

/** True when the name on disk is not NFC yet, i.e. renaming it to its own display name still changes something. */
export const needsNormalizing = (path: string) => rawBaseName(path) !== baseName(path);

export function joinLogicalPath(parent: string, name: string) {
  const cleanName = nfc(name).replaceAll("\\", "-").replaceAll("/", "-").replaceAll("\0", "");
  return `${parent === "/" ? "" : parent}/${cleanName}`;
}

/** Normalises a typed logical path. Returns null when the input can never be a valid logical path. */
export function normalizeLogicalPath(value: string, rootSlug?: string): string | null {
  const trimmed = value.trim().replaceAll("\\", "/");
  const withoutRoot = rootSlug && trimmed.startsWith(`${rootSlug}:`) ? trimmed.slice(rootSlug.length + 1).trim() : trimmed;
  if (!withoutRoot || withoutRoot === "/") return "/";
  if (withoutRoot.includes("\0")) return null;
  const parts = withoutRoot.split("/").filter(Boolean);
  if (parts.some((part) => part === "..")) return null;
  const normalized = parts.filter((part) => part !== ".").join("/");
  return normalized ? `/${normalized}` : "/";
}

export function ensureZipName(value: string) {
  const trimmed = value.trim() || "archive";
  return trimmed.toLowerCase().endsWith(".zip") ? trimmed : `${trimmed}.zip`;
}

export function triggerDownload(url: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
