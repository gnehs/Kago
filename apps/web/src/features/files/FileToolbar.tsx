import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Columns3, Ellipsis, FolderPlus, Info, LayoutGrid, List, PanelLeft, RotateCcw, Search, SlidersHorizontal, Square, Star, Upload, X } from "lucide-react";
import { KagoIconButton } from "@/components/kago/icon-button";
import { KagoDropdownMenu, KagoMenuCheckItem, KagoMenuHeading, KagoMenuItem, KagoMenuSeparator } from "@/components/kago/menu";
import { KagoDivider } from "@/components/kago/divider";
import { KagoSegmented } from "@/components/kago/segmented";
import { baseName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import { FOCUS_SEARCH_EVENT } from "@/features/workspace/useShortcuts";
import { resetFolderView, saveSettings, setFolderView } from "@/stores/settings";
import { toast } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type { FolderView, FolderWindow } from "@/types/kago";
import { Breadcrumb } from "./Breadcrumb";
import { sortColumns, toggleSort } from "./FileList";
import type { ResolvedView } from "./folderView";
import { t } from "@/lib/i18n";

/** Nine squares, drawn to sit beside the one and the four that lucide has. */
const Grid9 = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="lucide">
    {[3, 10, 17].flatMap((y) => [3, 10, 17].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="4" height="4" rx="1" />))}
  </svg>
);

/** The sizes of the icon view, in the order its button steps through them. The button shows the one in use. */
const iconSizes = [
  { size: "large", label: t("Large"), icon: <Square /> },
  { size: "medium", label: t("Medium"), icon: <LayoutGrid /> },
  { size: "small", label: t("Small"), icon: <Grid9 /> }
] as const;

type FileToolbarProps = {
  window: FolderWindow;
  /** Where the view of the folder comes from, and what is set for the folder itself. */
  folderView: ResolvedView;
  rootName: string;
  readonly: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  search: string;
  onSearch: (value: string) => void;
  onGo: (delta: -1 | 1) => void;
  onNavigate: (path: string) => void;
  onNewFolder: () => void;
  onUpload: () => void;
  /** Opens the sidebar over the list, in a window too narrow to keep it beside the list. */
  onOpenDrawer: () => void;
  /** The same actions as the right-click menu, for the selection or else the folder. Null when the folder cannot be read. */
  menu: ReactNode;
};


export function FileToolbar({ window, folderView, rootName, readonly, canGoBack, canGoForward, search, onSearch, onGo, onNavigate, onNewFolder, onUpload, onOpenDrawer, menu }: FileToolbarProps) {
  const store = useWorkspaceStore.getState;
  const sizeIndex = Math.max(0, iconSizes.findIndex(({ size }) => size === window.iconSize));
  const iconSize = iconSizes[sizeIndex]!;
  // Picking a view says how this folder is to be shown, here and in every window that comes to it.
  const setView = (view: Partial<FolderView>) => void setFolderView(window.rootSlug, window.logicalPath, view);
  const { own } = folderView;
  // Too narrow for the field beside the path, the bar keeps a button for it, and the field takes the path's place while it is in use.
  const [searching, setSearching] = useState(false);
  const searchShown = searching || Boolean(search);
  const searchField = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);
  const openSearch = () => {
    focusSearch.current = true;
    setSearching(true);
    // Already on show, it only needs the caret.
    searchField.current?.focus();
  };
  useEffect(() => {
    if (searching && focusSearch.current) searchField.current?.focus();
    focusSearch.current = false;
  }, [searching]);
  useEffect(() => {
    const onFocusSearch = (event: Event) => (event as CustomEvent<string>).detail === window.id && openSearch();
    globalThis.addEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
    return () => globalThis.removeEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
  }, [window.id]);
  const view: FolderView = { viewMode: window.viewMode, iconSize: window.iconSize, sortBy: window.sortBy, sortDirection: window.sortDirection };
  const viewOrigin =
    folderView.source === "folder"
      ? t("Set for this folder")
      : folderView.source === "parent"
        ? t("Follows “{folder}”", { folder: baseName(folderView.parent ?? "/") || rootName })
        : folderView.source === "auto"
          ? t("Chosen for what this folder holds")
          : t("Follows the default view");
  const viewModes = [
    { mode: "list", label: t("List"), icon: <List />, onClick: () => setView({ viewMode: "list" }) },
    {
      mode: "grid",
      label: window.viewMode === "grid" ? t("Icons ({size}) · click again to change size", { size: iconSize.label }) : t("Icons"),
      icon: iconSize.icon,
      // Already in the icon view, the button steps to the next size instead.
      onClick: () => setView(window.viewMode === "grid" ? { iconSize: iconSizes[(sizeIndex + 1) % iconSizes.length]!.size } : { viewMode: "grid" })
    },
    { mode: "columns", label: t("Columns"), icon: <Columns3 />, onClick: () => setView({ viewMode: "columns" }) }
  ] as const;

  // The list view sorts from its column headers; the other views have none.
  const sortItems = sortColumns.map(({ sortBy, label }) => (
    <KagoMenuItem
      key={sortBy}
      closeOnClick={false}
      icon={window.sortBy !== sortBy ? <span className="size-4" /> : window.sortDirection === "asc" ? <ArrowUp /> : <ArrowDown />}
      onClick={() => toggleSort(window, sortBy)}
    >
      {label}
    </KagoMenuItem>
  ));

  return (
    // A narrow window keeps what moves through folders and drops the rest, least needed first: each of those is still
    // in the menu at the end of the bar or on the folder's right click. The sidebar has no room beside the list there,
    // so its button opens it over the list instead.
    <div className="kago-toolbar @container flex h-10 shrink-0 items-center gap-1 border-b border-line-strong px-2 pointer-coarse:h-12">
      <KagoIconButton label={t("Sidebar")} className="hidden @lg:inline-flex" active={window.sidebarOpen !== false} onClick={() => store().updateWindow(window.id, { sidebarOpen: window.sidebarOpen === false })}><PanelLeft /></KagoIconButton>
      <KagoIconButton label={t("Sidebar")} className="@lg:hidden" onClick={onOpenDrawer}><PanelLeft /></KagoIconButton>
      <div className="kago-segments mr-1">
        <KagoIconButton label={t("Back")} size="sm" disabled={!canGoBack} onClick={() => onGo(-1)}><ChevronLeft /></KagoIconButton>
        <KagoIconButton label={t("Forward")} size="sm" disabled={!canGoForward} onClick={() => onGo(1)}><ChevronRight /></KagoIconButton>
      </div>
      <div className={cn("min-w-0 flex-1", searchShown ? "hidden @2xl:flex" : "flex")}>
        <Breadcrumb window={window} rootName={rootName} onNavigate={onNavigate} />
      </div>

      <KagoIconButton label={t("Search")} className={cn("@2xl:hidden", searchShown && "hidden")} onClick={openSearch}><Search /></KagoIconButton>
      <label className={cn("kago-well h-7 items-center gap-1.5 rounded-full px-2.5 @2xl:flex @2xl:w-40 @2xl:flex-none", searchShown ? "flex min-w-0 flex-1" : "hidden")}>
        <Search className="size-3.5 shrink-0 text-muted" />
        <input
          ref={searchField}
          type="search"
          aria-label={t("Search this folder and its subfolders")}
          placeholder={t("Search")}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          onBlur={() => setSearching(false)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            if (search) onSearch("");
            else event.currentTarget.blur();
          }}
        />
        {search ? (
          <button aria-label={t("Clear search")} className="text-muted hover:text-ink" onClick={() => onSearch("")}><X className="size-3.5" /></button>
        ) : null}
      </label>

      {/* A phone has no room for the field beside these, so they step aside while it is searched and come back with the path. */}
      <div className={cn("shrink-0 items-center gap-1", searchShown ? "hidden @md:flex" : "flex")}>
        <KagoDivider className="hidden @md:block" />
        {/* Already in the icon view, its segment steps to the next size instead; each mode says what a press of it does. */}
        <span className="hidden @md:contents">
          <KagoSegmented iconOnly label={t("View as")} options={viewModes.map(({ mode, label, icon }) => ({ value: mode, label, icon }))} value={window.viewMode} onChange={(mode) => viewModes.find((item) => item.mode === mode)?.onClick()} />
        </span>
        {/* A phone has no room for these beside the path: one button shows the view in use, and its menu holds every view, every size of icon and the order. */}
        <KagoDropdownMenu
          label={t("View as")}
          className="@md:hidden"
          menu={
            <>
              <KagoMenuCheckItem checked={window.viewMode === "list"} onClick={() => setView({ viewMode: "list" })}>{t("List")}</KagoMenuCheckItem>
              {iconSizes.map(({ size, label }) => (
                <KagoMenuCheckItem key={size} checked={window.viewMode === "grid" && window.iconSize === size} hint={label} onClick={() => setView({ viewMode: "grid", iconSize: size })}>
                  {t("Icons")}
                </KagoMenuCheckItem>
              ))}
              <KagoMenuCheckItem checked={window.viewMode === "columns"} onClick={() => setView({ viewMode: "columns" })}>{t("Columns")}</KagoMenuCheckItem>
              {window.viewMode === "list" ? null : (
                <>
                  <KagoMenuSeparator />
                  <KagoMenuHeading>{t("Sort by")}</KagoMenuHeading>
                  {sortItems}
                </>
              )}
            </>
          }
        >
          {viewModes.find(({ mode }) => mode === window.viewMode)?.icon ?? <List />}
        </KagoDropdownMenu>

        {window.viewMode === "list" ? null : (
          <KagoDropdownMenu label={t("Sort by")} className="hidden @md:flex" menu={sortItems}>
            <ArrowUpDown />
          </KagoDropdownMenu>
        )}
        <KagoDropdownMenu
          label={t("View options")}
          className="hidden @md:flex"
          menu={
            <>
              <div className="px-2 py-1 text-xs text-muted">{viewOrigin}</div>
              <KagoMenuSeparator />
              {/* Passing the view down passes all of it, as it looks now, not just the parts set by hand. */}
              <KagoMenuItem
                closeOnClick={false}
                // It is switched on and off, so it shows a box that is ticked or empty, not a tick that is there or missing.
                icon={<span className="flex size-4 items-center justify-center"><input type="checkbox" aria-hidden tabIndex={-1} readOnly checked={Boolean(own?.recursive)} className="kago-checkbox pointer-events-none" /></span>}
                onClick={() => void setFolderView(window.rootSlug, window.logicalPath, own?.recursive ? { recursive: false } : { ...view, recursive: true })}
              >
                {t("Apply to subfolders")}
              </KagoMenuItem>
              <KagoMenuItem
                icon={<Star />}
                onClick={() => {
                  void saveSettings({ defaultView: view });
                  toast(t("Folders without a view of their own now open like this one"));
                }}
              >
                {t("Use as default")}
              </KagoMenuItem>
              <KagoMenuItem icon={<RotateCcw />} disabled={!own || !(own.viewMode || own.iconSize || own.sortBy || own.recursive)} onClick={() => void resetFolderView(window.rootSlug, window.logicalPath)}>
                {t("Reset to inherited setting")}
              </KagoMenuItem>
            </>
          }
        >
          <SlidersHorizontal />
        </KagoDropdownMenu>
      </div>

      <KagoDivider className="hidden @xl:block" />
      <KagoIconButton label={t("New folder")} className="hidden @xl:inline-flex" disabled={readonly} onClick={onNewFolder}><FolderPlus /></KagoIconButton>
      <KagoIconButton label={t("Upload files")} className="hidden @xl:inline-flex" disabled={readonly} onClick={onUpload}><Upload /></KagoIconButton>
      <KagoDivider className="hidden @sm:block" />
      {/* The narrowest window leaves it to the menu beside it, which has it too. */}
      <KagoIconButton label={t("Info (⌘I)")} className="hidden @sm:inline-flex" active={Boolean(window.inspectorOpen)} onClick={() => store().updateWindow(window.id, { inspectorOpen: !window.inspectorOpen })}><Info /></KagoIconButton>
      {menu ? <KagoDropdownMenu label={window.selectedItems.length > 0 ? t("All actions for the selection") : t("Folder actions")} menu={menu}><Ellipsis /></KagoDropdownMenu> : null}
    </div>
  );
}
