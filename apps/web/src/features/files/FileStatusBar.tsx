import { useMemo, type ReactNode } from "react";
import { Archive, Download, FolderInput, Inbox, Trash2 } from "lucide-react";
import type { useFileList } from "@/api/hooks";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { formatSize } from "@/lib/format";
import type { FileItem } from "@/types/kago";
import { canTrash } from "./FileMenu";
import type { FileSearch } from "./useFileSearch";
import type { FileActions } from "./useFileActions";
import type { classifyFileWindowError } from "./WindowErrorState";

type FileStatusBarProps = {
  selectedItems: FileItem[];
  /** Everything the window's folder holds. */
  allItems: FileItem[];
  readonly: boolean;
  actions: FileActions;
  error: ReturnType<typeof classifyFileWindowError>;
  search: FileSearch;
  fileList: ReturnType<typeof useFileList>;
};

/** The strip under the window: what is selected and what can be done with it, or else what the folder (or the search) holds. */
export function FileStatusBar({ selectedItems, allItems, readonly, actions, error, search, fileList }: FileStatusBarProps) {
  const { searching, results, found, pending: searchPending, searched } = search;
  const selectedPaths = selectedItems.map((item) => item.path);
  // What the folder holds, for the status bar: how many of each, and how much the files weigh.
  const summary = useMemo(() => {
    const files = allItems.filter((item) => item.kind === "file");
    const folders = allItems.length - files.length;
    // Said the way the rest is, in folders and files: an empty folder is not "0 items" beside "2 files".
    if (allItems.length === 0) return t("Empty folder");
    const counts = [folders > 0 ? t("{count} folder | {count} folders", { count: folders }) : null, files.length > 0 ? t("{count} file | {count} files", { count: files.length }) : null].filter(Boolean).join(t(", "));
    return files.length > 0 ? `${counts} · ${formatSize(files.reduce((total, item) => total + item.size, 0))}` : counts;
  }, [allItems]);

  return (
    <footer className="kago-toolbar @container flex h-10 shrink-0 items-center border-t border-line pr-2 pl-4 text-xs text-muted pointer-coarse:h-12">
      {selectedItems.length > 0 ? (
        <>
          <span className="min-w-0 flex-1 truncate font-medium text-ink">
            {t("{count} selected", { count: selectedItems.length })}
            {selectedItems.every((item) => item.kind === "file") ? ` · ${formatSize(selectedItems.reduce((total, item) => total + item.size, 0))}` : ""}
          </span>
          <Action label={t("Download")} icon={<Download />} onClick={() => void actions.download(selectedItems)} />
          <Action label={t("Move to…")} icon={<FolderInput />} disabled={!canTrash(readonly, selectedItems)} onClick={() => void actions.sendTo("move", selectedPaths)} />
          <Action label={t("Add to Shelf")} icon={<Inbox />} onClick={() => void actions.addToShelf(selectedPaths)} />
          <Action label={t("Compress")} icon={<Archive />} disabled={readonly} onClick={() => void actions.compress(selectedPaths)} />
          <Action label={t("Move to Trash")} icon={<Trash2 />} disabled={!canTrash(readonly, selectedItems)} onClick={() => void actions.trash(selectedPaths)} />
        </>
      ) : (
        <span className="truncate">{error ? t("Couldn’t load") : searching ? (results?.truncated ? t("Showing the first {count} matches", { count: found.length }) : t("{count} item found | {count} items found", { count: found.length })) : summary}{error ? "" : searching ? (searchPending ? ` · ${t("Searching…")}` : searched.isError && results ? ` · ${t("Couldn’t load")}` : "") : fileList.isError ? ` · ${t("Couldn’t load")}` : fileList.data?.partial ? ` · ${t("Loading…")}` : ""}</span>
      )}
    </footer>
  );
}

/** One thing to do with the selection, by name where there is room for it. */
function Action({ label, icon, ...props }: { label: string; icon: ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost" title={label} aria-label={label} className="h-7.5 px-2.5 text-xs pointer-coarse:h-10 @max-lg:px-2" {...props}>
      {icon}
      <span className="@max-lg:hidden">{label}</span>
    </Button>
  );
}
