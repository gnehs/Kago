import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { byName } from "@/lib/sort";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ChevronRight, ClipboardPaste, Copy, Download, ExternalLink, FolderOpen, FolderPlus, PanelTop, Pencil, Scissors, Star, StarOff, Trash2 } from "lucide-react";
import { useFileList } from "@/api/hooks";
import { KagoLocationIcon } from "@/components/kago/app-icon";
import { KagoContextMenu, KagoMenuItem, KagoMenuSeparator } from "@/components/kago/menu";
import { baseName, nfc, parentPath } from "@/lib/paths";
import { usePointerDrag } from "@/lib/usePointerDrag";
import { cn } from "@/lib/utils";
import { folderKey, setFavorite, useIsFavorite, useSettingsStore } from "@/stores/settings";
import { useWorkspaceStore } from "@/stores/workspace";
import { useClipboardStore, type FileRef } from "@/stores/clipboard";
import type { FileWindow, Root } from "@/types/kago";
import { FileIcon } from "@/components/kago/file-icon";
import { downloadFiles, newFolderIn, pasteClipboard, renameFile, setClipboard, trashFiles } from "./fileActions";
import { t } from "@/lib/i18n";

const FOLDER = { kind: "folder", type: "", name: "" } as const;
const INDENT = 14;
/** A folder of thousands of folders is not drawn whole in the tree; the rest are reached through the list beside it. */
const MAX_CHILDREN = 300;
const MIN_WIDTH = 144;
const MAX_WIDTH = 420;

/** How long a drag rests on a closed folder before it opens, to let the drop go further in. */
const SPRING_MS = 700;


type Tree = {
  window: FileWindow;
  expanded: ReadonlySet<string>;
  toggle: (key: string) => void;
  expand: (key: string) => void;
  onNavigate: (folder: FileRef) => void;
  /** The locations nothing can be dropped into. */
  readonly: ReadonlySet<string>;
  /** The locations kept on another machine. */
  remote: ReadonlySet<string>;
  /** The folder a drag is over, by `folderKey`. */
  dropTarget: string | null;
  setDropTarget: (key: string | null) => void;
  onDropInto: (event: React.DragEvent, folder: FileRef) => void;
  /** The one row Tab lands on, by `folderKey`; the arrow keys move it. */
  tabStop: string | null;
  setTabStop: (key: string) => void;
  queryClient: QueryClient;
  /** How many items are waiting to be pasted. */
  clipCount: number;
};

const navItems = (from: HTMLElement) => [...(from.closest("nav")?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
const levelOf = (element: HTMLElement) => Number(element.getAttribute("aria-level") ?? 0);

/**
 * Arrow-key movement over the rows of the sidebar, as the tree pattern has it. Every row is one stop in a single
 * order down the sidebar; `folder` is set on rows that open in place, with what left and right do to them.
 */
function navigate(event: React.KeyboardEvent<HTMLElement>, activate: () => void, folder?: { open: boolean; setOpen: (open: boolean) => void }) {
  const row = event.currentTarget;
  if (event.target !== row || event.altKey) return;
  const rows = navItems(row);
  const at = rows.indexOf(row);
  const level = levelOf(row);
  let next: HTMLElement | undefined;
  if (event.key === "ArrowDown") next = rows[at + 1];
  else if (event.key === "ArrowUp") next = rows[at - 1];
  else if (event.key === "Home") next = rows[0];
  else if (event.key === "End") next = rows.at(-1);
  else if (event.key === "ArrowRight" && folder) {
    if (!folder.open) folder.setOpen(true);
    else if (rows[at + 1] && levelOf(rows[at + 1]!) > level) next = rows[at + 1];
  } else if (event.key === "ArrowLeft" && folder) {
    if (folder.open) folder.setOpen(false);
    else next = rows.slice(0, at).reverse().find((candidate) => levelOf(candidate) > 0 && levelOf(candidate) < level);
  } else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate();
    return;
  } else return;
  event.preventDefault();
  next?.focus();
}

/** True once `active` has held for `ms`, so a wait that ends quickly shows nothing. */
function useAfter(active: boolean, ms: number) {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) return setElapsed(false);
    const timer = setTimeout(() => setElapsed(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && elapsed;
}

/** How wide the sidebar is, in every window: what stands above it is as wide, so the two read as one column. */
export const useSidebarWidth = () => useWorkspaceStore((state) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, state.sidebar.width ?? 212)));

/** True for a folder and for everything inside it. */
const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/**
 * Every location and the folders inside, as a tree down the left side of a file window. It shows where the
 * window is among them, and reaches any other folder without going through the ones in between.
 */
export function Sidebar({
  window,
  roots,
  onNavigate,
  onDragTarget,
  onDropInto,
  drawer
}: {
  window: FileWindow;
  roots: Root[];
  onNavigate: (folder: FileRef) => void;
  /** Drawn over the list from the left edge, for a window too narrow to keep it beside the list; Escape closes it. */
  drawer?: { close: () => void };
  /** A drag has come over a folder of the tree, which is then where it would land, not the window's own folder. */
  onDragTarget: () => void;
  onDropInto: (event: React.DragEvent, folder: FileRef) => void;
}) {
  const width = useSidebarWidth();
  const resizeHandlers = usePointerDrag(
    () => width,
    (origin, dx) => useWorkspaceStore.getState().updateSidebar({ width: Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, origin + dx))) })
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const queryClient = useQueryClient();
  const clipCount = useClipboardStore((state) => state.clip?.items.length ?? 0);
  const readonly = useMemo(() => new Set(roots.filter((root) => root.readonly).map((root) => root.slug)), [roots]);
  const remote = useMemo(() => new Set(roots.filter((root) => root.provider !== "local").map((root) => root.slug)), [roots]);

  const expand = (key: string) => setExpanded((previous) => (previous.has(key) ? previous : new Set(previous).add(key)));

  // A drag resting on a closed folder opens it, so what is dragged can be taken further in without letting go.
  useEffect(() => {
    if (!dropTarget) return;
    const timer = setTimeout(() => expand(dropTarget), SPRING_MS);
    return () => clearTimeout(timer);
  }, [dropTarget]);

  // Wherever the window goes, the way down to it is opened, so the folder it shows is always in the tree.
  useEffect(() => {
    setExpanded((previous) => {
      const next = new Set(previous);
      for (let path = window.logicalPath; path !== "/"; ) {
        path = parentPath(path);
        next.add(folderKey(window.rootSlug, path));
      }
      return next.size === previous.size ? previous : next;
    });
  }, [window.rootSlug, window.logicalPath]);

  // Tab lands on the row last focused, else on the window's own folder. When that row is not drawn, on the first one.
  const tabStop = focusKey ?? folderKey(window.rootSlug, window.logicalPath);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- rows are drawn by folders that load on their own, so this checks after every render, not when tabStop changes.
  useLayoutEffect(() => {
    const rows = navRef.current ? [...navRef.current.querySelectorAll<HTMLElement>("[data-nav]")] : [];
    if (rows.length > 0 && !rows.some((row) => row.dataset.nav === tabStop)) setFocusKey(rows[0]!.dataset.nav!);
  });

  const tree = useMemo<Tree>(
    () => ({
      window,
      expanded,
      onNavigate,
      readonly,
      remote,
      dropTarget,
      setDropTarget: (key) => {
        if (key) onDragTarget();
        setDropTarget(key);
      },
      onDropInto,
      tabStop,
      setTabStop: setFocusKey,
      queryClient,
      clipCount,
      expand,
      toggle: (key) =>
        setExpanded((previous) => {
          const next = new Set(previous);
          if (!next.delete(key)) next.add(key);
          return next;
        })
    }),
    [window, expanded, onNavigate, readonly, remote, dropTarget, onDragTarget, onDropInto, tabStop, queryClient, clipCount]
  );

  const allFavorites = useSettingsStore((state) => state.favorites);
  const favorites = useMemo(() => allFavorites.filter((favorite) => roots.some((root) => root.slug === favorite.rootSlug)), [allFavorites, roots]);

  // The locations on other machines stand apart from the server's own, which answer faster and are always there.
  const sections = [
    { label: t("Locations"), roots: roots.filter((root) => !remote.has(root.slug)) },
    { label: t("Remote locations"), roots: roots.filter((root) => remote.has(root.slug)) }
  ];

  return (
    <nav
      ref={navRef}
      aria-label={t("Folders")}
      className={cn(
        "shrink-0 kago-side border-r border-line select-none",
        drawer ? "kago-drawer absolute inset-y-0 left-0 z-30 flex w-[min(18rem,85%)] shadow-window @lg/body:hidden" : "relative hidden max-w-[50%] @lg/body:flex"
      )}
      style={drawer ? undefined : { width }}
      onKeyDown={drawer ? (event) => event.key === "Escape" && (event.stopPropagation(), drawer.close()) : undefined}
    >
      {drawer ? null : <div className="absolute inset-y-0 -right-1 z-10 w-2 cursor-ew-resize touch-none" {...resizeHandlers} />}
      <div className="flex min-w-0 flex-1 scroll-fade scroll-py-9 flex-col overflow-y-auto p-2">
        {favorites.length > 0 ? (
          <div className="mb-3 flex flex-col">
            <span className="px-2 pt-1.5 pb-1.5 text-xs font-medium text-muted">{t("Favorites")}</span>
            <div role="list" aria-label={t("Favorites")} className="flex flex-col gap-px">
              {favorites.map((favorite) => (
                <Favorite key={folderKey(favorite.rootSlug, favorite.path)} tree={tree} rootSlug={favorite.rootSlug} path={favorite.path} label={favorite.path === "/" ? (roots.find((root) => root.slug === favorite.rootSlug)?.name ?? favorite.rootSlug) : baseName(favorite.path)} />
              ))}
            </div>
          </div>
        ) : null}
        {sections.map((section, index) =>
          section.roots.length === 0 ? null : (
            <div key={section.label} className={cn("flex flex-col", index > 0 && "mt-3")}>
              <span className="px-2 pt-1.5 pb-1.5 text-xs font-medium text-muted">{section.label}</span>
              <div role="tree" aria-label={section.label} className="flex flex-col gap-px">
                {section.roots.map((root) => (
                  <Node key={root.slug} tree={tree} rootSlug={root.slug} path="/" label={root.name} depth={0} />
                ))}
              </div>
            </div>
          )
        )}
      </div>
    </nav>
  );
}

/** A folder kept at hand. Unlike the tree it does not open in place: it takes the window there, and takes drops. */
function Favorite({ tree, rootSlug, path, label }: { tree: Tree; rootSlug: string; path: string; label: string }) {
  const { window } = tree;
  const store = useWorkspaceStore.getState;
  // The tree keys its folders the same way, so a favorite gets its own drop key to light up apart from them.
  const key = `favorite\n${folderKey(rootSlug, path)}`;
  const current = window.rootSlug === rootSlug && window.logicalPath === path;
  const here = { rootSlug, path };
  const openTab = () => store().openTab(window.id, { rootSlug, logicalPath: path });
  return (
    <KagoContextMenu
      menu={
        <>
          <KagoMenuItem icon={<FolderOpen />} onClick={() => tree.onNavigate(here)}>{t("Open")}</KagoMenuItem>
          <KagoMenuItem icon={<PanelTop />} onClick={openTab}>{t("Open in new tab")}</KagoMenuItem>
          <KagoMenuItem icon={<ExternalLink />} onClick={() => store().openWindow({ rootSlug, logicalPath: path })}>{t("Open in new window")}</KagoMenuItem>
          <KagoMenuSeparator />
          <KagoMenuItem icon={<StarOff />} onClick={() => void setFavorite(here, false)}>{t("Remove from Favorites")}</KagoMenuItem>
        </>
      }
    >
      <div
        role="listitem"
        data-nav={key}
        tabIndex={tree.tabStop === key ? 0 : -1}
        aria-current={current ? "location" : undefined}
        onFocus={(event) => event.target === event.currentTarget && tree.setTabStop(key)}
        onKeyDown={(event) => navigate(event, () => tree.onNavigate(here))}
        className={cn("flex h-7.5 pointer-coarse:h-10 items-center gap-2 outline-none focus-ring rounded-md pr-2 pl-2", current ? "kago-highlight font-medium" : "hover:bg-hover", tree.dropTarget === key && "ring-2 ring-accent ring-inset")}
        onClick={(event) => (event.metaKey || event.ctrlKey ? openTab() : tree.onNavigate(here))}
        onAuxClick={(event) => event.button === 1 && openTab()}
        onDragOver={(event) => {
          event.stopPropagation();
          if (tree.readonly.has(rootSlug)) return;
          event.preventDefault();
          if (tree.dropTarget !== key) tree.setDropTarget(key);
        }}
        onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && tree.dropTarget === key && tree.setDropTarget(null)}
        onDrop={(event) => {
          event.stopPropagation();
          tree.setDropTarget(null);
          if (!tree.readonly.has(rootSlug)) tree.onDropInto(event, here);
        }}
      >
        {path !== "/" ? <FileIcon item={FOLDER} /> : <KagoLocationIcon slug={rootSlug} remote={tree.remote.has(rootSlug)} />}
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </div>
    </KagoContextMenu>
  );
}

function Node({ tree, rootSlug, path, label, depth, locked }: { tree: Tree; rootSlug: string; path: string; label: string; depth: number; /** The folder itself cannot be changed. */ locked?: boolean }) {
  const { window, queryClient } = tree;
  const store = useWorkspaceStore.getState;
  const key = folderKey(rootSlug, path);
  const open = tree.expanded.has(key);
  const current = window.rootSlug === rootSlug && window.logicalPath === path;
  const row = useRef<HTMLDivElement>(null);
  const here = { rootSlug, path };
  const favorite = useIsFavorite(rootSlug, path);
  const openTab = () => store().openTab(window.id, { rootSlug, logicalPath: path });
  const readonly = locked || tree.readonly.has(rootSlug);
  /** Where the window is, when that is this folder or somewhere inside it. */
  const inside = window.rootSlug === rootSlug && isWithin(window.logicalPath, path) ? window.logicalPath.slice(path.length) : null;

  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);

  return (
    <>
      <KagoContextMenu
        menu={
          <>
            <KagoMenuItem icon={<FolderOpen />} onClick={() => tree.onNavigate(here)}>{t("Open")}</KagoMenuItem>
            <KagoMenuItem icon={<PanelTop />} onClick={openTab}>{t("Open in new tab")}</KagoMenuItem>
            <KagoMenuItem icon={<ExternalLink />} onClick={() => store().openWindow({ rootSlug, logicalPath: path })}>{t("Open in new window")}</KagoMenuItem>
            <KagoMenuSeparator />
            <KagoMenuItem icon={<FolderPlus />} disabled={readonly} onClick={() => void newFolderIn(queryClient, here, window.id).then((made) => made && tree.expand(key))}>{t("New folder")}</KagoMenuItem>
            {tree.clipCount > 0 ? <KagoMenuItem icon={<ClipboardPaste />} disabled={readonly} onClick={() => void pasteClipboard(queryClient, here, window.id)}>{t("Paste {count} item | Paste {count} items", { count: tree.clipCount })}</KagoMenuItem> : null}
            <KagoMenuItem icon={favorite ? <StarOff /> : <Star />} onClick={() => void setFavorite(here, !favorite)}>{favorite ? t("Remove from Favorites") : t("Add to Favorites")}</KagoMenuItem>
            {path === "/" ? null : (
              <>
                <KagoMenuSeparator />
                <KagoMenuItem icon={<Copy />} onClick={() => setClipboard("copy", [here])}>{t("Copy")}</KagoMenuItem>
                <KagoMenuItem icon={<Scissors />} disabled={readonly} onClick={() => setClipboard("cut", [here])}>{t("Cut")}</KagoMenuItem>
                {/* Every window showing the folder, or one inside it, follows it to its new name; renameFile sees to that. */}
                <KagoMenuItem icon={<Pencil />} disabled={readonly} onClick={() => void renameFile(queryClient, { ...here, name: label }, undefined, window.id)}>{t("Rename")}</KagoMenuItem>
                <KagoMenuItem icon={<Download />} onClick={() => downloadFiles(rootSlug, [{ path, kind: "folder" }])}>{t("Download")}</KagoMenuItem>
                <KagoMenuSeparator />
                {/* A window left inside a folder that is gone steps out to the one that held it. */}
                <KagoMenuItem icon={<Trash2 />} destructive disabled={readonly} onClick={() => void trashFiles(queryClient, [here], window.id).then((task) => task && inside !== null && tree.onNavigate({ rootSlug, path: parentPath(path) }))}>{t("Move to Trash")}</KagoMenuItem>
              </>
            )}
          </>
        }
      >
        <div
          ref={row}
          role="treeitem"
          data-nav={key}
          tabIndex={tree.tabStop === key ? 0 : -1}
          aria-level={depth + 1}
          aria-expanded={open}
          aria-current={current ? "location" : undefined}
          onFocus={(event) => event.target === event.currentTarget && tree.setTabStop(key)}
          onKeyDown={(event) => navigate(event, () => (event.metaKey || event.ctrlKey ? openTab() : tree.onNavigate(here)), { open, setOpen: (next) => (next ? tree.expand(key) : open && tree.toggle(key)) })}
          className={cn("flex h-7.5 pointer-coarse:h-10 items-center gap-2 outline-none focus-ring rounded-md pr-2", // A favorite is marked where it stands among the favorites; two marks would read as two places.
            current ? cn("font-medium", favorite ? "hover:bg-hover" : "kago-highlight") : "hover:bg-hover", tree.dropTarget === key && "ring-2 ring-accent ring-inset")}
          style={{ paddingLeft: 4 + depth * INDENT }}
          onClick={(event) => (event.metaKey || event.ctrlKey ? openTab() : tree.onNavigate(here))}
          onAuxClick={(event) => event.button === 1 && openTab()}
          onDragOver={(event) => {
            // The window underneath takes drops for the folder it shows; over the tree a drop belongs to the folder under it, or to none.
            event.stopPropagation();
            if (tree.readonly.has(rootSlug)) return;
            event.preventDefault();
            if (tree.dropTarget !== key) tree.setDropTarget(key);
          }}
          onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && tree.dropTarget === key && tree.setDropTarget(null)}
          onDrop={(event) => {
            event.stopPropagation();
            tree.setDropTarget(null);
            if (!tree.readonly.has(rootSlug)) tree.onDropInto(event, here);
          }}
        >
          <button
            className="kago-hit-slop flex size-4 shrink-0 items-center justify-center rounded-sm text-muted outline-none hover:text-ink"
            aria-label={open ? t("Collapse folder") : t("Expand folder")}
            tabIndex={-1}
            onClick={(event) => {
              // The arrow only opens the folder in the tree; it does not take the window there.
              event.stopPropagation();
              tree.toggle(key);
            }}
          >
            <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
          </button>
          {path !== "/" ? <FileIcon item={FOLDER} /> : <KagoLocationIcon slug={rootSlug} remote={tree.remote.has(rootSlug)} />}
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </div>
      </KagoContextMenu>
      {open ? (
        <div role="group" className="contents">
          <Children tree={tree} rootSlug={rootSlug} path={path} depth={depth + 1} />
        </div>
      ) : null}
    </>
  );
}

/** The folders inside one that is open in the tree. They are only asked for once it is opened. */
function Children({ tree, rootSlug, path, depth }: { tree: Tree; rootSlug: string; path: string; depth: number }) {
  const list = useFileList(rootSlug, path);
  const folders = useMemo(() => list.data?.items.filter((item) => item.kind === "folder").sort((a, b) => byName.compare(a.name, b.name)), [list.data]);
  const showLoading = useAfter(list.isPending, 300);
  const note = (text: string) => (
    <span className="truncate py-1 text-xs text-muted" style={{ paddingLeft: 24 + depth * INDENT }}>{text}</span>
  );

  // A folder still being read has only shown the first of what it holds, and one whose reading failed may not have shown all.
  const status = list.isError ? note(t("Couldn’t load")) : list.data?.partial ? note(t("Loading…")) : null;

  if (!folders) return list.isError ? status : showLoading ? note(t("Loading…")) : null;
  if (folders.length === 0) return status ?? note(t("No folders inside"));
  return (
    <>
      {folders.slice(0, MAX_CHILDREN).map((folder) => (
        <Node key={folder.path} tree={tree} rootSlug={rootSlug} path={folder.path} label={nfc(folder.name)} depth={depth} locked={folder.readonly} />
      ))}
      {folders.length > MAX_CHILDREN ? note(t("{count} more folder | {count} more folders", { count: folders.length - MAX_CHILDREN })) : null}
      {status}
    </>
  );
}
