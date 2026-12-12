import { downloadUrl, zipDownloadUrl } from "@/api/client";
import { nfc } from "@/lib/paths";
import type { FileRef } from "@/stores/clipboard";
import type { FileItem } from "@/types/kago";

/** What a drag of Kago's own items carries, for a file window or the Shelf to read where it is dropped. */
export const KAGO_DRAG_TYPE = "application/kago-files";

type Dragged = Pick<FileItem, "path" | "name" | "kind">;

/**
 * Starts a drag of items out of where they are shown. Dropped on a file window or the Shelf they are copied or moved;
 * outside the browser they are downloaded, when they all come from one location, since one address downloads from one place.
 */
export function startDragOut(event: React.DragEvent, items: Array<Dragged & FileRef>) {
  const { dataTransfer } = event;
  dataTransfer.setData(KAGO_DRAG_TYPE, JSON.stringify(items.map(({ rootSlug, path }) => ({ rootSlug, path }))));
  dataTransfer.effectAllowed = "copyMove";
  const rootSlug = items[0]?.rootSlug;
  if (rootSlug !== undefined && items.every((item) => item.rootSlug === rootSlug)) setDragDownload(dataTransfer, rootSlug, items);
  setDragPreview(dataTransfer, event.currentTarget, items.length);
}

/** The items a drag started by `startDragOut` carries; none for anything else. */
export function readDraggedFiles(dataTransfer: DataTransfer): FileRef[] {
  try {
    const parsed = JSON.parse(dataTransfer.getData(KAGO_DRAG_TYPE) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item?.rootSlug === "string" && typeof item?.path === "string") : [];
  } catch {
    return [];
  }
}

/** Addresses longer than this are refused by servers and proxies on the way, so a selection that large is not offered. */
const MAX_URL_LENGTH = 6000;

/**
 * Lets a drag that leaves the browser land as a file: Chromium downloads the address straight to where it is dropped
 * (the desktop, a Finder window), under the name given here. A file arrives as itself; a folder or several items as one zip.
 * Other browsers ignore the entry, and the Download command stays the dependable way.
 * The address has to be known as the drag starts, which is why nothing here asks the server first.
 */
function setDragDownload(dataTransfer: DataTransfer, rootSlug: string, items: Dragged[]) {
  const first = items[0];
  if (!first) return;
  const single = items.length === 1 && first.kind === "file";
  const path = single ? downloadUrl(rootSlug, first.path) : zipDownloadUrl(rootSlug, items.map((item) => item.path));
  const url = new URL(path, location.href).href;
  if (url.length > MAX_URL_LENGTH) return;
  const name = single ? first.name : items.length === 1 ? `${first.name}.zip` : "Kago.zip";
  // The three parts are separated by colons, so the name cannot hold one.
  dataTransfer.setData("DownloadURL", `${single ? "application/octet-stream" : "application/zip"}:${nfc(name).replace(/[:/\\]/g, "-")}:${url}`);
}

const PREVIEW_SIZE = 48;

/**
 * What follows the pointer: the item's own icon or thumbnail rather than a ghost of its whole row,
 * with the number of items on its corner when there are several.
 */
function setDragPreview(dataTransfer: DataTransfer, source: Element, count: number) {
  const picture = source.querySelector("img[src], svg.kago-tile, svg.kago-icon");
  if (!picture) return;
  const preview = document.createElement("div");
  // It has to be in the document to be drawn, so it waits off-screen until the browser has taken its picture.
  preview.className = "pointer-events-none fixed -top-[200px] -left-[200px] flex size-16 items-center justify-center";
  for (const offset of count > 1 ? [5, 0] : [0]) {
    const copy = picture.cloneNode(true) as HTMLElement | SVGElement;
    copy.removeAttribute("loading");
    copy.setAttribute("class", `${copy.getAttribute("class") ?? ""} absolute drop-shadow-sm`);
    Object.assign(copy.style, { width: "auto", height: "auto", maxWidth: `${PREVIEW_SIZE}px`, maxHeight: `${PREVIEW_SIZE}px`, translate: `${offset}px ${-offset}px`, opacity: offset ? "0.6" : "" });
    if (copy instanceof SVGElement) Object.assign(copy.style, { width: `${PREVIEW_SIZE}px`, height: `${PREVIEW_SIZE}px` });
    preview.append(copy);
  }
  if (count > 1) {
    const badge = document.createElement("span");
    badge.className = "absolute top-0 right-0 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#ff3b30] px-1.5 text-[11px] font-semibold text-white tabular-nums shadow-sm";
    badge.textContent = String(count);
    preview.append(badge);
  }
  document.body.append(preview);
  dataTransfer.setDragImage(preview, 32, 32);
  setTimeout(() => preview.remove());
}
