import { useMemo } from "react";
import { nfc } from "@/lib/paths";
import { uploadFraction } from "@/lib/workModel";
import { isUploadActive, useUploadStore, type UploadPhase } from "@/stores/uploads";

/** Something on its way into the folder shown, drawn where it will be until the listing has it. */
export type PendingItem = { key: string; name: string; kind: "file" | "folder"; phase: UploadPhase; fraction: number | null };

/**
 * What this tab is uploading as it bears on one folder: the items on their way into it, and how far along the
 * uploads into each folder inside it are, so that a drop on a folder's row shows on that row.
 */
export function useUploadsHere(rootSlug: string, path: string, listedNames: string[]) {
  const uploads = useUploadStore((state) => state.uploads);
  return useMemo(() => {
    const there = new Set(listedNames.map(nfc));
    const pending: PendingItem[] = [];
    const into = new Map<string, number | null>();
    const prefix = path === "/" ? "/" : `${path}/`;
    for (const upload of uploads) {
      if (!isUploadActive(upload) || upload.destination.rootSlug !== rootSlug) continue;
      if (upload.destination.path === path) {
        for (const item of upload.items) {
          if (there.has(nfc(item.name))) continue;
          pending.push({ key: `${upload.id}:${item.name}`, name: item.name, kind: item.kind, phase: upload.phase, fraction: upload.phase === "reading" || item.total <= 0 ? null : item.loaded / item.total });
        }
      } else if (upload.destination.path.startsWith(prefix)) {
        const child = prefix + upload.destination.path.slice(prefix.length).split("/")[0]!;
        into.set(child, uploadFraction(upload));
      }
    }
    return { pending, into };
  }, [uploads, rootSlug, path, listedNames]);
}
