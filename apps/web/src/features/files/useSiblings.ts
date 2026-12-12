import { useMemo } from "react";
import { useFileList } from "@/api/hooks";
import { parentPath } from "@/lib/paths";
import { byName } from "@/lib/sort";
import type { FileItem } from "@/types/kago";

/** The items that pass `test`, by name with numbers as numbers, the way the file list shows them. */
export const inNameOrder = (items: readonly FileItem[], test: (item: FileItem) => boolean) => items.filter(test).sort((a, b) => byName.compare(a.name, b.name));

/**
 * The files of the folder a file is in that a preview steps through, and the ones either side of it. `test` is read
 * once per listing, so it has to be the same function every render. `position` is -1 while the file is not among them.
 */
export function useSiblings(rootSlug: string, path: string, test: (item: FileItem) => boolean, enabled = true) {
  const folder = useFileList(rootSlug, parentPath(path), enabled);
  const list = useMemo(() => inNameOrder(folder.data?.items ?? [], test), [folder.data, test]);
  const position = list.findIndex((item) => item.path === path);
  return { folder, list, position, previous: position > 0 ? list[position - 1] : undefined, next: position >= 0 ? list[position + 1] : undefined };
}
