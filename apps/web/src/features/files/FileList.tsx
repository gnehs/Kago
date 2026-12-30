import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { thumbnailUrl } from "@/api/client";
import { KagoLoading } from "@/components/kago/empty-state";
import { KagoProgressRing } from "@/components/kago/progress-ring";
import { TagDots } from "@/features/tags/TagDots";
import { formatDate, formatRecentDate, formatSize, kindLabel } from "@/lib/format";
import { parentPath } from "@/lib/paths";
import { cn } from "@/lib/utils";
import { useClipboardStore } from "@/stores/clipboard";
import { setFolderView } from "@/stores/settings";
import { folderTitle, useFocused, useWorkspaceStore } from "@/stores/workspace";
import type { FileItem, FolderView, FolderWindow } from "@/types/kago";
import { startDragOut } from "./dragOut";
import { FileIcon, FileTile } from "@/components/kago/file-icon";
import { FileThumbnail } from "@/components/kago/file-thumbnail";
import { GRID_SIZES, LIST_HEADER_HEIGHT, revealIndex, useFileLayout, useVisibleRange, type FileLayout, type FileTree } from "./fileLayout";
import { RenameField, useRenamingPath } from "./RenameField";
import { useTouchPress, type TouchPress } from "./useTouchPress";
import type { PendingItem } from "./useUploadsHere";
import { t } from "@/lib/i18n";

type FileListProps = {
  window: FolderWindow;
  items: FileItem[];
  /** Folders opened in place, in the list view. */
  tree?: FileTree;
  /** The folder a search was made in: each item found below it says which folder inside it it is in. */
  locateFrom?: string;
  /** The scroll container the list sits in, and where each item is laid out inside it. */
  scroller: HTMLElement | null;
  layout: FileLayout;
  onSelect: (event: React.MouseEvent, item: FileItem) => void;
  /** A folder can be opened where it is, in a tab of its own, or in a window of its own. */
  onOpen: (item: FileItem, where?: "window" | "tab") => void;
  onContextItem: (item: FileItem) => void;
  /** A finger tapping an item, where a mouse would click it. */
  onTap: (item: FileItem) => void;
  /** A finger resting on an item. */
  onHold: (item: FileItem) => void;
  /** Dropping onto a folder puts the items inside it. Omitted when the window cannot be written to. */
  onDropInto?: (event: React.DragEvent, folder: FileItem) => void;
  /** How far along the uploads into each folder listed are, by its path; nothing for one still being read. */
  uploadsInto?: Map<string, number | null>;
};

type ViewProps = FileListProps & { selectedPaths: Set<string>; dropTarget: string | null; setDropTarget: (path: string | null) => void; cutPaths: Set<string> };

/** One listbox of items: the ids its rows are known by, and the fingers on them. */
type Listbox = { id: string; press: TouchPress };

function useListbox(onHold: (item: FileItem) => void): Listbox {
  return { id: useId(), press: useTouchPress(onHold) };
}

/**
 * What a listbox says about itself. The row of the item selected last is the active one, but it can only be pointed
 * at while it is rendered.
 */
function listboxProps({ id }: Listbox, label: string, items: FileItem[], range: { start: number; end: number }, last: string | undefined) {
  const at = last === undefined ? -1 : items.slice(range.start, range.end).findIndex((item) => item.path === last);
  return { role: "listbox", tabIndex: 0, "aria-multiselectable": true, "aria-label": label, "aria-activedescendant": at < 0 ? undefined : `${id}-${range.start + at}` } as const;
}

/** Behaviour shared by every view: selection, open, drag source, folder drop target and context-menu target. */
function itemProps({ window, items, selectedPaths, onSelect, onOpen, onContextItem, onTap, onDropInto, setDropTarget }: ViewProps, { id, press }: Listbox, item: FileItem, index: number) {
  const selected = selectedPaths.has(item.path);
  const dropHandlers =
    item.kind === "folder" && onDropInto
      ? {
          onDragOver(event: React.DragEvent) {
            event.preventDefault();
            setDropTarget(item.path);
          },
          onDragLeave(event: React.DragEvent) {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
          },
          onDrop(event: React.DragEvent) {
            event.preventDefault();
            // The window underneath is a drop target too; this drop belongs to the folder.
            event.stopPropagation();
            setDropTarget(null);
            onDropInto(event, item);
          }
        }
      : {};
  return {
    ...dropHandlers,
    ...press.handlers(item),
    id: `${id}-${index}`,
    "data-file-path": item.path,
    "data-file-kind": item.kind,
    "aria-selected": selected,
    // Only the rows near the viewport are rendered, so the full size of the list has to be stated.
    "aria-setsize": items.length,
    "aria-posinset": index + 1,
    draggable: true,
    onDragStart(event: React.DragEvent) {
      // Dragging an item that is not selected picks it up alone, and selects it, as a click would have.
      const dragged = selected ? items.filter((entry) => selectedPaths.has(entry.path)) : [item];
      if (!selected) useWorkspaceStore.getState().selectItems(window.id, [item.path]);
      startDragOut(event, dragged.map((entry) => ({ ...entry, rootSlug: window.rootSlug })));
    },
    onClick(event: React.MouseEvent) {
      const from = press.click();
      if (from === "pointer") onSelect(event, item);
      else if (from === "tap") onTap(item);
    },
    onDoubleClick: () => press.click() === "pointer" && onOpen(item),
    onAuxClick(event: React.MouseEvent) {
      if (event.button === 1 && item.kind === "folder") onOpen(item, "tab");
    },
    onContextMenu: () => press.contextMenu(item) || onContextItem(item)
  };
}

const selectedClass = (focused: boolean, selected: boolean) => (selected ? (focused ? "kago-selection" : "bg-idle") : "hover:bg-hover");

/**
 * Where a chosen row stands among the chosen rows around it. Rows chosen one under another are drawn as one block,
 * so each has to know whether the block carries on above it and below it.
 */
function selectionRun(items: FileItem[], index: number, selectedPaths: Set<string>) {
  if (!selectedPaths.has(items[index]!.path)) return undefined;
  const above = index > 0 && selectedPaths.has(items[index - 1]!.path);
  const below = index < items.length - 1 && selectedPaths.has(items[index + 1]!.path);
  return above && below ? "middle" : above ? "end" : below ? "start" : undefined;
}

/** Folder under a drag, and items waiting to be moved by a cut. */
const stateClass = ({ dropTarget, cutPaths }: ViewProps, item: FileItem) => cn(dropTarget === item.path && "ring-2 ring-accent ring-inset", cutPaths.has(item.path) && "kago-cut");

export function FileList(props: FileListProps) {
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const clip = useClipboardStore((state) => state.clip);
  const rootSlug = props.window.rootSlug;
  const cutPaths = useMemo(() => new Set(clip?.mode === "cut" ? clip.items.filter((item) => item.rootSlug === rootSlug).map((item) => item.path) : []), [clip, rootSlug]);
  const selectedItems = props.window.selectedItems;
  const selectedPaths = useMemo(() => new Set(selectedItems), [selectedItems]);
  const view = { ...props, selectedPaths, dropTarget, setDropTarget, cutPaths };
  return props.window.viewMode === "grid" ? <GridView {...view} /> : <ListView {...view} />;
}

function ListView(props: ViewProps) {
  const { window, items, tree, locateFrom, layout, selectedPaths } = props;
  const focused = useFocused(window.id);
  const range = useVisibleRange(props.scroller, layout, items.length);
  const list = useListbox(props.onHold);
  const renaming = useRenamingPath(window.id);
  return (
    <div className="@container min-w-0">
      <div className="sticky top-0 z-[1] flex items-center gap-2 border-b border-line bg-surface px-4 text-xs text-muted" style={{ height: LIST_HEADER_HEIGHT }}>
        <SortHeader window={window} sortBy="name" label={t("Name")} className="min-w-0 flex-1" />
        <SortHeader window={window} sortBy="mtime" label={t("Modified")} className="hidden w-36 @md:flex" />
        <SortHeader window={window} sortBy="size" label={t("Size")} className="w-20 justify-end @xl:mr-4" />
        <SortHeader window={window} sortBy="type" label={t("Kind")} className="hidden w-24 @xl:flex" />
      </div>
      <div {...listboxProps(list, folderTitle(window.rootSlug, window.logicalPath), items, range, window.selectedItems.at(-1))} className="outline-none" style={{ height: range.height + layout.bottom, paddingTop: range.offset }}>
        {items.slice(range.start, range.end).map((item, offset) => {
          const selected = selectedPaths.has(item.path);
          const open = tree?.expanded.has(item.path) ?? false;
          return (
            <div key={item.path} role="option" data-run={selectionRun(items, range.start + offset, selectedPaths)} className={cn("mx-2 flex h-(--kago-row-h) items-center gap-2 rounded-md px-2", selectedClass(focused, selected), stateClass(props, item))} {...itemProps(props, list, item, range.start + offset)} {...(renaming === item.path && { draggable: false })}>
              <span className="flex min-w-0 flex-1 items-center gap-2" style={{ paddingLeft: (tree?.depths[range.start + offset] ?? 0) * TREE_INDENT }}>
                {tree ? (
                  item.kind === "folder" ? (
                    <button
                      className={cn("kago-hit-slop -mx-1 flex size-4 shrink-0 items-center justify-center rounded-sm outline-none", selected && focused ? "text-inherit" : "text-muted hover:text-ink")}
                      aria-label={open ? t("Collapse folder") : t("Expand folder")}
                      aria-expanded={open}
                      tabIndex={-1}
                      onClick={(event) => {
                        // The arrow only opens the folder in place; it neither selects the row nor enters the folder.
                        event.stopPropagation();
                        tree.setExpanded(item.path, !open);
                      }}
                      onDoubleClick={(event) => event.stopPropagation()}
                    >
                      <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
                    </button>
                  ) : (
                    <span className="-mx-1 size-4 shrink-0" />
                  )
                ) : null}
                <FileIcon item={item} />
                {renaming === item.path ? <RenameField className="-ml-1 flex-1" /> : <span className="truncate">{item.name}</span>}
                <TagDots tags={item.tags} />
                <UploadRing into={props.uploadsInto} item={item} selected={selected && focused} />
                {locateFrom !== undefined && whereIn(locateFrom, item) ? <span className={cn("ml-1 min-w-0 shrink-[2] truncate text-xs", !selected && "text-muted")} dir="rtl" title={whereIn(locateFrom, item)}><bdi>{whereIn(locateFrom, item)}</bdi></span> : null}
              </span>
              <span className={cn("hidden w-36 truncate tabular-nums @md:block", !selected && "text-muted")} title={formatDate(item.mtime)}>{formatRecentDate(item.mtime)}</span>
              <span className={cn("w-20 text-right tabular-nums @xl:mr-4", !selected && "text-muted")}>{item.kind === "folder" ? "—" : formatSize(item.size)}</span>
              <span className={cn("hidden w-24 truncate @xl:block", !selected && "text-muted")}>{kindLabel(item)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Where inside `folder` an item lies, as the path from there to the folder holding it; nothing when it is in `folder` itself. */
function whereIn(folder: string, item: FileItem) {
  const parent = parentPath(item.path);
  if (parent === folder) return "";
  return folder === "/" ? parent.slice(1) : parent.slice(folder.length + 1);
}

/** How far each level of an opened folder is set in from the one above. */
const TREE_INDENT = 16;

export const sortColumns: Array<{ sortBy: FolderView["sortBy"]; label: string }> = [
  { sortBy: "name", label: t("Name") },
  { sortBy: "mtime", label: t("Modified") },
  { sortBy: "size", label: t("Size") },
  { sortBy: "type", label: t("Kind") }
];

/** The direction a column is sorted in when it is first picked: sizes and dates start largest or newest first. */
export const firstDirection = (sortBy: FolderView["sortBy"]): FolderView["sortDirection"] => (sortBy === "size" || sortBy === "mtime" ? "desc" : "asc");

/** Picks a sort column for the folder a window shows; picking the current one again flips its direction. */
export function toggleSort(window: FolderWindow, sortBy: FolderView["sortBy"]) {
  const sortDirection = window.sortBy === sortBy ? (window.sortDirection === "asc" ? "desc" : "asc") : firstDirection(sortBy);
  void setFolderView(window.rootSlug, window.logicalPath, { sortBy, sortDirection });
}

function SortHeader({ window, sortBy, label, className }: { window: FolderWindow; sortBy: FolderView["sortBy"]; label: string; className?: string }) {
  const active = window.sortBy === sortBy;
  const ascending = window.sortDirection === "asc";
  const sort = () => toggleSort(window, sortBy);

  return (
    <button className={cn("flex h-full items-center gap-1 outline-none hover:text-ink", active && "font-medium text-ink", className)} onClick={sort}>
      {label}
      {active ? ascending ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
    </button>
  );
}

function GridView(props: ViewProps) {
  const { window, items, layout, selectedPaths } = props;
  const focused = useFocused(window.id);
  const range = useVisibleRange(props.scroller, layout, items.length);
  const { icon } = GRID_SIZES[window.iconSize];
  const list = useListbox(props.onHold);
  const renaming = useRenamingPath(window.id);
  return (
    <div
      {...listboxProps(list, folderTitle(window.rootSlug, window.logicalPath), items, range, window.selectedItems.at(-1))}
      className="grid content-start px-2 outline-none"
      style={{ gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`, gap: layout.gap, height: layout.top + range.height + layout.bottom, paddingTop: layout.top + range.offset }}
    >
      {items.slice(range.start, range.end).map((item, offset) => {
        const selected = selectedPaths.has(item.path);
        return (
          // Every cell is the same height whatever the length of its name, so rows can be placed without measuring them.
          <div key={item.path} role="option" title={props.locateFrom !== undefined ? whereIn(props.locateFrom, item) || undefined : undefined} className={cn("flex flex-col items-center gap-1 overflow-hidden rounded-md p-1.5", stateClass(props, item))} style={{ height: layout.cellHeight }} {...itemProps(props, list, item, range.start + offset)} {...(renaming === item.path && { draggable: false })}>
            <div className={cn("flex shrink-0 items-center justify-center rounded-md", selected && (focused ? "kago-selection" : "bg-idle"))} style={{ width: icon + 8, height: icon + 8 }}>
              <FileThumbnail url={thumbnailUrl(window.rootSlug, item.path)} item={item} size={icon} />
            </div>
            {renaming === item.path ? <RenameField className="w-full shrink-0 text-center" /> : <span className={cn("line-clamp-2 max-w-full rounded-sm px-1.5 text-center leading-4 break-words", selected && selectedClass(focused, true))}>
              <TagDots tags={item.tags} className="mr-1 inline-flex align-[-1px]" />
              <FittedName name={item.name} file={item.kind === "file"} width={layout.cellWidth - 24} />
              <UploadRing into={props.uploadsInto} item={item} selected={selected && focused} className="ml-1 inline-block align-[-2px]" />
            </span>}
          </div>
        );
      })}
    </div>
  );
}

/** On a folder's row, how far along what is being uploaded into it is. */
function UploadRing({ into, item, selected, className }: { into?: Map<string, number | null>; item: FileItem; selected: boolean; className?: string }) {
  if (!into?.has(item.path)) return null;
  return (
    <span role="img" aria-label={t("Uploading…")} className={cn("shrink-0", className)}>
      <KagoProgressRing value={into.get(item.path) ?? 0} className={cn("size-3.5", !selected && "text-accent")} />
    </span>
  );
}

const measurer = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");

/**
 * A name in two lines at most, as Finder sets one under an icon: one that does not fit gives way in the middle, so
 * that how it ends, and a file's extension with it, can still be read. The extension is never broken across lines.
 */
function FittedName({ name, file, width }: { name: string; file: boolean; width: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const dot = name.lastIndexOf(".");
  const ext = file && dot > 0 && name.length - dot <= 8 ? name.slice(dot) : "";
  const stem = ext ? name.slice(0, dot) : name;
  const [head, setHead] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!ref.current || !measurer || width <= 0) return;
    measurer.font = getComputedStyle(ref.current).font;
    // Lines are not filled to the last pixel where they wrap, so a little of each is left over.
    const room = width * 2 * 0.92;
    if (measurer.measureText(name).width <= room) return setHead(null);
    const tail = stem.slice(-3) + ext;
    const chars = Array.from(stem.slice(0, -3));
    let low = 0;
    let high = chars.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (measurer.measureText(`${chars.slice(0, mid).join("")}…${tail}`).width <= room) low = mid;
      else high = mid - 1;
    }
    setHead(`${chars.slice(0, low).join("")}…`);
  }, [name, stem, ext, width]);
  return (
    <span ref={ref} title={head === null ? undefined : name}>
      {head === null ? stem : head + stem.slice(-3)}
      {ext ? <span className="whitespace-nowrap">{ext}</span> : null}
    </span>
  );
}

/**
 * What is on its way into the folder shown, after what is there: each as a row or an icon of its own, drawn in a
 * paler ink, with how far along it is. It is not an item yet, so it cannot be selected or opened.
 */
export function PendingUploads({ items, after, grid, tree, layout, iconSize }: { items: PendingItem[]; /** How many items the folder shows before them. */ after: number; grid: boolean; /** The rows above leave room for the arrows of folders that open in place. */ tree: boolean; layout: FileLayout; iconSize: FolderWindow["iconSize"] }) {
  if (items.length === 0) return null;
  const state = (item: PendingItem) =>
    item.phase === "reading" ? <span className="truncate text-xs text-muted">{t("Reading…")}</span> : item.phase === "queued" ? <span className="truncate text-xs text-muted">{t("Queued")}</span> : <progress className="h-1 w-full" value={item.fraction ?? undefined} max={1} />;
  if (grid) {
    const { icon } = GRID_SIZES[iconSize];
    // They take up the cells after the last item rather than a row of their own: pulled up from the foot of the grid
    // above to the row where the next item would go, and started in the column it would take.
    const pitch = layout.cellHeight + layout.gap;
    const above = layout.top + Math.max(0, Math.ceil(after / layout.columns) * pitch - layout.gap) + layout.bottom;
    // An empty folder draws no grid to be pulled up from: they start where its first item would.
    const lift = after === 0 ? -layout.top : above - (layout.top + Math.floor(after / layout.columns) * pitch);
    return (
      <div role="status" aria-label={t("Uploading…")} className="grid content-start px-2 pb-2" style={{ gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`, gap: layout.gap, marginTop: -lift, paddingTop: 0 }}>
        {items.map((item, index) => (
          <div key={item.key} className="flex flex-col items-center gap-1 overflow-hidden rounded-md p-1.5" style={{ height: layout.cellHeight, gridColumnStart: index === 0 ? (after % layout.columns) + 1 : undefined }}>
            <div className="relative flex shrink-0 items-center justify-center" style={{ width: icon + 8, height: icon + 8 }}>
              <span style={{ width: icon, height: icon }}>
                <FileTile item={{ kind: item.kind, type: "", name: item.name }} className="block" />
              </span>
              {/* Over the foot of the icon, as Finder draws a copy coming in, so the name below keeps its two lines. */}
              <progress className="absolute inset-x-[15%] bottom-0 h-1 w-auto" value={item.phase === "reading" ? undefined : (item.fraction ?? 0)} max={1} aria-label={item.phase === "queued" ? t("Queued") : undefined} />
            </div>
            <span className="line-clamp-2 max-w-full px-1.5 text-center leading-4 wrap-anywhere text-muted">
              <FittedName name={item.name} file={item.kind === "file"} width={layout.cellWidth - 24} />
            </span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div role="status" aria-label={t("Uploading…")} className="@container pb-2">
      {items.map((item) => (
        <div key={item.key} className="mx-2 flex h-(--kago-row-h) items-center gap-2 rounded-md px-2">
          {tree ? <span className="-mx-1 size-4 shrink-0" /> : null}
          <FileIcon item={{ kind: item.kind, type: "", name: item.name }} />
          <span className="min-w-0 flex-1 truncate text-muted">{item.name}</span>
          <span className="flex w-28 shrink-0 items-center justify-end @md:w-56">{state(item)}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * One column of the column view: a folder, and what it holds once that is known. `loading` while only the first of
 * it has come, and `failed` when it could not be read whole.
 */
export type FileColumn = { folder: string; items: FileItem[] | undefined; loading?: boolean; failed?: boolean };

type FileColumnsProps = Pick<FileListProps, "window" | "onOpen" | "onContextItem"> & {
  /** The window's folder first, then each folder opened from the column before it. */
  columns: FileColumn[];
  onSelect: (event: React.MouseEvent, item: FileItem, column: number) => void;
  onTap: (item: FileItem, column: number) => void;
  onHold: (item: FileItem, column: number) => void;
  /** A click on the empty part of a column, which goes back to the folder that column shows. */
  onSelectColumn: (column: number) => void;
  onDropInto?: (event: React.DragEvent, folder: string) => void;
  /** Filled in with the way to scroll each column to one of its items. */
  revealers: React.RefObject<Array<((index: number) => void) | undefined>>;
};

/**
 * Columns side by side, each a level further in: selecting a folder lists what it holds in the next column,
 * so the way down to an item stays in sight.
 */
export function FileColumns(props: FileColumnsProps) {
  const { window, columns } = props;
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const clip = useClipboardStore((state) => state.clip);
  const cutPaths = useMemo(() => new Set(clip?.mode === "cut" ? clip.items.filter((item) => item.rootSlug === window.rootSlug).map((item) => item.path) : []), [clip, window.rootSlug]);
  const selectedPaths = useMemo(() => new Set(window.selectedItems), [window.selectedItems]);
  const strip = useRef<HTMLDivElement>(null);
  const deepest = columns.at(-1)!.folder;

  // As many whole columns as come closest to 224px each fill the strip, so scrolled to either end no column is cut.
  // Measured before the scroll below, which needs the final widths to land on the last column.
  useLayoutEffect(() => {
    const element = strip.current!;
    const fit = () => {
      const count = String(Math.max(1, Math.round(element.clientWidth / 224)));
      if (element.style.getPropertyValue("--columns") === count) return;
      element.style.setProperty("--columns", count);
      element.scrollLeft = element.scrollWidth;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The column just opened is the one being looked at, so it is brought into view.
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, [deepest]);

  return (
    <div ref={strip} className="flex min-w-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden select-none">
      {columns.map((column, index) => (
        <Column key={column.folder} {...props} column={column} index={index} opened={columns[index + 1]?.folder} selectedPaths={selectedPaths} cutPaths={cutPaths} dropTarget={dropTarget} setDropTarget={setDropTarget} />
      ))}
    </div>
  );
}

function Column({ column, index, opened, revealers, onSelect, onTap, onHold, onSelectColumn, onDropInto, ...shared }: FileColumnsProps & Pick<ViewProps, "selectedPaths" | "cutPaths" | "dropTarget" | "setDropTarget"> & { column: FileColumn; index: number; /** The folder of this column that the next one shows. */ opened?: string }) {
  const { window, dropTarget, setDropTarget } = shared;
  const focused = useFocused(window.id);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const layout = useFileLayout(scroller, "columns", window.iconSize);
  const items = column.items ?? EMPTY;
  const range = useVisibleRange(scroller, layout, items.length);
  const view: ViewProps = { ...shared, items, scroller, layout, onSelect: (event, item) => onSelect(event, item, index), onTap: (item) => onTap(item, index), onHold: (item) => onHold(item, index), onDropInto: onDropInto ? (event, folder) => onDropInto(event, folder.path) : undefined };
  const list = useListbox(view.onHold);
  const renaming = useRenamingPath(window.id);

  useEffect(() => {
    const list = revealers.current;
    list[index] = (item) => scroller && revealIndex(scroller, layout, item);
    return () => void (list[index] = undefined);
  }, [revealers, index, scroller, layout]);

  const onBlank = (event: React.SyntheticEvent) => !(event.target as Element).closest("[data-file-path]");

  return (
    <div
      ref={setScroller}
      {...listboxProps(list, folderTitle(window.rootSlug, column.folder), items, range, window.selectedItems.at(-1))}
      data-folder={column.folder}
      className={cn("relative w-[calc(100%/var(--columns))] shrink-0 snap-start overflow-x-hidden overflow-y-auto border-r border-line outline-none", window.selectedItems.length === 0 && "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent/60", dropTarget === column.folder && "bg-hover")}
      onClick={(event) => onBlank(event) && onSelectColumn(index)}
      onDragOver={(event) => {
        // A folder row under the pointer takes the drop itself; anywhere else it goes to the folder this column shows.
        if (onDropInto && !(event.target as Element).closest("[data-file-kind=folder]")) setDropTarget(column.folder);
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDropTarget(null)}
      onDrop={(event) => {
        setDropTarget(null);
        if (!onDropInto) return;
        event.stopPropagation();
        onDropInto(event, column.folder);
      }}
    >
      {items.length === 0 && column.failed ? (
        <p className="m-0 px-3 py-2.5 text-muted">{t("Couldn’t load")}</p>
      ) : items.length === 0 && (column.items === undefined || column.loading) ? (
        <KagoLoading />
      ) : items.length === 0 ? (
        <p className="m-0 px-3 py-2.5 text-muted">{t("Empty folder")}</p>
      ) : (
        <div style={{ height: layout.top + range.height + layout.bottom, paddingTop: layout.top + range.offset }}>
          {items.slice(range.start, range.end).map((item, offset) => {
            const selected = shared.selectedPaths.has(item.path);
            return (
              // A folder the next column was opened from stays marked after the selection has moved on into it.
              <div key={item.path} role="option" data-run={selectionRun(items, range.start + offset, shared.selectedPaths)} className={cn("mx-2 flex h-(--kago-row-h) items-center gap-2 rounded-md px-2", selected ? selectedClass(focused, true) : item.path === opened ? "bg-idle" : "hover:bg-hover", stateClass(view, item))} {...itemProps(view, list, item, range.start + offset)} {...(renaming === item.path && { draggable: false })}>
                <FileIcon item={item} />
                {renaming === item.path ? <RenameField className="-ml-1 flex-1" /> : <span className="min-w-0 flex-1 truncate">{item.name}</span>}
                <TagDots tags={item.tags} />
                {item.kind === "folder" ? <ChevronRight className={cn("size-3.5 shrink-0", !selected && "text-faint")} /> : null}
              </div>
            );
          })}
        </div>
      )}
      {/* What came before the reading failed is shown, but not as all there is. */}
      {items.length > 0 && column.failed ? <p className="m-0 px-3 py-2.5 text-muted">{t("Couldn’t load")}</p> : null}
    </div>
  );
}

const EMPTY: FileItem[] = [];
