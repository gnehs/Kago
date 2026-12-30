import { useEffect, useMemo, useRef, useState } from "react";
import { byName } from "@/lib/sort";
import { keys } from "@/api/keys";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FolderPlus } from "lucide-react";
import { api } from "@/api/client";
import { useFileList } from "@/api/hooks";
import { Button } from "@/components/ui/button";
import { controlClass, FieldGroup, Input } from "@/components/ui/input";
import { baseName, displayPath, nfc } from "@/lib/paths";
import { run } from "@/lib/run";
import { cn } from "@/lib/utils";
import type { Root } from "@/types/kago";
import { KagoLocationIcon } from "./app-icon";
import { KagoDialog, KagoDialogActions } from "./dialog";
import { FileIcon } from "./file-icon";
import { t } from "@/lib/i18n";
import { KagoSpinner } from "@/components/kago/empty-state";

export type FolderRef = { rootSlug: string; path: string };

/** What a picker that takes files too hands back: where it is, and enough of it to draw its icon. */
export type PickedItem = FolderRef & { kind: "file" | "folder"; name: string; type: string };

const FOLDER = { kind: "folder", type: "", name: "" } as const;
const folderOf = (folder: FolderRef, name = ""): PickedItem => ({ ...folder, kind: "folder", name, type: "" });
const INDENT = 14;
/** A folder of thousands of folders is not drawn whole; the ones past this are reached by typing the path. */
const MAX_CHILDREN = 300;
const keyOf = (folder: FolderRef) => `${folder.rootSlug}\n${folder.path}`;

/** The folder and every folder it lies in, outermost first. */
function lineage(folder: FolderRef): FolderRef[] {
  const parts = folder.path.split("/").filter(Boolean);
  return [{ rootSlug: folder.rootSlug, path: "/" }, ...parts.map((_, index) => ({ rootSlug: folder.rootSlug, path: `/${parts.slice(0, index + 1).join("/")}` }))];
}

const RootGlyph = ({ root }: { root: Root }) => <KagoLocationIcon slug={root.slug} remote={root.provider !== "local"} />;

/**
 * A folder of some location, as a field of a form: it shows where it points and opens a picker to point it
 * elsewhere, so that nobody has to type a path.
 */
export function FolderField({ label, hint, roots, value, onChange, writable, className }: { label: string; hint?: string; roots: Root[]; value: FolderRef; onChange: (folder: FolderRef) => void; /** The folder is one to put things in: locations that cannot be written to are not offered. */ writable?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const root = roots.find((item) => item.slug === value.rootSlug);
  return (
    <FieldGroup label={label} hint={hint} className={className}>
      <button type="button" aria-label={`${label}: ${displayPath(root?.name ?? value.rootSlug, value.path)}`} className={cn(controlClass, "kago-raised flex items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent/60")} onClick={() => setOpen(true)}>
        {root && value.path === "/" ? <RootGlyph root={root} /> : <FileIcon item={FOLDER} className="shrink-0" />}
        {/* Cut short at its start: the end of a path is what tells one folder from the next. */}
        <span className="min-w-0 flex-1 truncate text-left [direction:rtl]"><bdi>{displayPath(root?.name ?? value.rootSlug, value.path)}</bdi></span>
        <span className="shrink-0 text-xs text-muted">{t("Choose…")}</span>
      </button>
      <KagoDialog open={open} onClose={() => setOpen(false)} title={label} className="w-[min(480px,calc(100%-32px))]">
        {open ? <Picker roots={roots} initial={folderOf(value)} writable={writable} onCancel={() => setOpen(false)} onChoose={(folder) => { onChange({ rootSlug: folder.rootSlug, path: folder.path }); setOpen(false); }} /> : null}
      </KagoDialog>
    </FieldGroup>
  );
}

/**
 * The same picker for a place where a file will do as well as a folder (what to share): it lists what is in each
 * folder, files included, and hands back whichever was chosen with its name and type.
 */
export function ItemPickerDialog({ open, onClose, title, roots, value, onChoose }: { open: boolean; onClose: () => void; title: string; roots: Root[]; value: PickedItem | FolderRef | null; onChoose: (item: PickedItem) => void }) {
  return (
    <KagoDialog open={open} onClose={onClose} title={title} className="w-[min(480px,calc(100%-32px))]">
      {open ? <Picker files roots={roots} initial={value && "kind" in value ? value : folderOf(value ?? { rootSlug: roots[0]?.slug ?? "", path: "/" })} onCancel={onClose} onChoose={(item) => { onChoose(item); onClose(); }} /> : null}
    </KagoDialog>
  );
}

/** Asks where something is to go: the same picker, with the folders likely to be meant a press away and a button that says what it does. */
export function DestinationDialog({ open, scope, onClose, onGone, title, confirmLabel, roots, start, staying, places, onChoose }: { open: boolean; scope: string | null; onClose: () => void; onGone?: () => void; title: string; confirmLabel: string; roots: Root[]; start: FolderRef; staying?: FolderRef; places: FolderRef[]; onChoose: (folder: FolderRef) => void }) {
  return (
    <KagoDialog open={open} scope={scope} onClose={onClose} onGone={onGone} title={title} className="w-[min(480px,calc(100%-32px))]">
      <Picker writable roots={roots} initial={folderOf(start)} staying={staying} places={places} confirmLabel={confirmLabel} onCancel={onClose} onChoose={({ rootSlug, path }) => onChoose({ rootSlug, path })} />
    </KagoDialog>
  );
}

type Tree = { roots: Root[]; selected: PickedItem; expanded: ReadonlySet<string>; select: (item: PickedItem) => void; toggle: (folder: FolderRef) => void; choose: (item: PickedItem) => void; writable?: boolean; /** Files are listed and can be chosen. */ files?: boolean };

function Picker({ roots, initial, writable, files, places = [], confirmLabel, staying, onCancel, onChoose }: { roots: Root[]; initial: PickedItem; writable?: boolean; files?: boolean; /** Folders a press away above the tree. */ places?: FolderRef[]; /** What choosing does, when it does more than fill in a field. */ confirmLabel?: string; /** Where things are already: opened to show the folders in it, and not a place to choose. */ staying?: FolderRef; onCancel: () => void; onChoose: (item: PickedItem) => void }) {
  const queryClient = useQueryClient();
  const offered = useMemo(() => (writable ? roots.filter((root) => !root.readonly) : roots), [roots, writable]);
  const [selected, setSelected] = useState<PickedItem>(() => (offered.some((root) => root.slug === initial.rootSlug) ? initial : folderOf({ rootSlug: offered[0]?.slug ?? "", path: "/" })));
  // Opened down to where it points, so the item chosen last is in sight.
  const [expanded, setExpanded] = useState(() => new Set(lineage(selected).slice(0, staying ? undefined : -1).map(keyOf).concat(offered.length === 1 ? [keyOf({ rootSlug: offered[0]!.slug, path: "/" })] : [])));
  const [naming, setNaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const root = offered.find((item) => item.slug === selected.rootSlug);
  const stays = (folder: FolderRef) => Boolean(staying) && keyOf(folder) === keyOf(staying!);
  const expand = (folder: FolderRef) => setExpanded((current) => new Set(current).add(keyOf(folder)));

  async function createFolder() {
    const name = nfc(naming ?? "").trim();
    if (!name || creating) return;
    setCreating(true);
    const made = await run(() => api<{ path: string }>("/api/fs/mkdir", { method: "POST", body: JSON.stringify({ rootSlug: selected.rootSlug, path: selected.path, name }) }), t("Couldn’t create the folder"));
    setCreating(false);
    if (!made) return;
    await queryClient.invalidateQueries({ queryKey: keys.fs.list(selected.rootSlug, selected.path) });
    expand(selected);
    setSelected(folderOf({ rootSlug: selected.rootSlug, path: made.path }, baseName(made.path)));
    setNaming(null);
  }

  const tree: Tree = {
    roots: offered,
    selected,
    expanded,
    writable,
    files,
    select: setSelected,
    choose: (item) => stays(item) || onChoose(item),
    toggle: (folder) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(keyOf(folder))) next.add(keyOf(folder));
        return next;
      })
  };

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex min-h-0 flex-col gap-3 p-4 pt-2">
        {places.length > 0 ? (
          <div role="group" aria-label={t("Favorites and recent folders")} className="flex flex-wrap gap-1.5">
            {places.map((place) => {
              const current = keyOf(place) === keyOf(selected);
              const root = offered.find((item) => item.slug === place.rootSlug);
              if (!root) return null;
              return (
                <button
                  key={keyOf(place)}
                  type="button"
                  aria-pressed={current}
                  title={displayPath(root.name, place.path)}
                  className={cn("flex h-7.5 max-w-44 items-center gap-1.5 rounded-md px-2.5 outline-none focus-ring pointer-coarse:h-10", current ? "kago-selection" : "kago-raised")}
                  onClick={() => {
                    setSelected(folderOf(place, baseName(place.path)));
                    setExpanded((open) => new Set([...open, ...lineage(place).slice(0, -1).map(keyOf)]));
                  }}
                >
                  {place.path === "/" ? <RootGlyph root={root} /> : <FileIcon item={FOLDER} />}
                  <span className="truncate">{baseName(place.path) || root.name}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        <div role="tree" aria-label={t("Folders")} className="kago-well h-[min(22rem,50vh)] overflow-y-auto overscroll-contain rounded-md p-1">
          {offered.length === 0 ? <p className="m-0 p-3 text-muted">{t("There is no location to choose a folder in.")}</p> : null}
          {offered.map((item) => <Node key={item.id} tree={tree} entry={folderOf({ rootSlug: item.slug, path: "/" }, item.name)} depth={0} root={item} />)}
        </div>
        {naming === null ? (
          <p className="m-0 flex min-w-0 items-center gap-2 text-xs text-muted">
            <span className="min-w-0 flex-1 truncate text-left [direction:rtl]"><bdi>{root ? displayPath(root.name, selected.path) : ""}</bdi></span>
          </p>
        ) : (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              // The picker stands inside another form, which is not what Return is for here.
              event.preventDefault();
              event.stopPropagation();
              void createFolder();
            }}
          >
            <Input autoFocus aria-label={t("New folder")} placeholder={t("untitled folder")} value={naming} onChange={(event) => setNaming(event.target.value)} onKeyDown={(event) => event.key === "Escape" && (event.stopPropagation(), setNaming(null))} />
            <Button type="submit" disabled={!naming.trim() || creating}>{creating ? <KagoSpinner className="text-inherit" /> : null}{t("Create")}</Button>
          </form>
        )}
      </div>
      <KagoDialogActions>
        <Button size="lg" className="mr-auto" disabled={!root || Boolean(root.readonly) || selected.kind === "file" || naming !== null} onClick={() => setNaming("")}><FolderPlus />{t("New folder")}</Button>
        <Button size="lg" onClick={onCancel}>{t("Cancel")}</Button>
        <Button size="lg" variant="default" disabled={!root || stays(selected)} onClick={() => onChoose(selected)}>{confirmLabel ?? t("Choose")}</Button>
      </KagoDialogActions>
    </div>
  );
}

function Node({ tree, entry, depth, root }: { tree: Tree; entry: PickedItem; depth: number; /** The location itself, for the row that stands for its top. */ root?: Root }) {
  const isFile = entry.kind === "file";
  const open = !isFile && tree.expanded.has(keyOf(entry));
  const current = tree.selected.rootSlug === entry.rootSlug && tree.selected.path === entry.path;
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);

  return (
    <>
      <div
        ref={row}
        role="treeitem"
        tabIndex={current ? 0 : -1}
        aria-expanded={isFile ? undefined : open}
        aria-selected={current}
        className={cn("flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 outline-none select-none focus-ring", current ? "kago-selection" : "hover:bg-hover")}
        style={{ paddingLeft: 4 + depth * INDENT }}
        onClick={() => tree.select(entry)}
        onDoubleClick={() => tree.choose(entry)}
        onKeyDown={(event) => {
          if (event.key === "Enter") tree.choose(entry);
          else if (event.key === "ArrowRight" && !isFile && !open) tree.toggle(entry);
          else if (event.key === "ArrowLeft" && open) tree.toggle(entry);
          else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            // The rows as they stand on the page are the order the arrows walk them in.
            const rows = [...(row.current?.closest("[role=tree]")?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
            const next = rows[rows.indexOf(row.current!) + (event.key === "ArrowDown" ? 1 : -1)];
            next?.click();
            next?.focus();
          } else return;
          event.preventDefault();
        }}
      >
        {isFile ? (
          <span className="size-4 shrink-0" />
        ) : (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? t("Collapse folder") : t("Expand folder")}
            className={cn("flex size-4 shrink-0 items-center justify-center rounded-sm outline-none", current ? "text-inherit" : "text-muted hover:text-ink")}
            onClick={(event) => {
              event.stopPropagation();
              tree.toggle(entry);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
          </button>
        )}
        {root ? <RootGlyph root={root} /> : <FileIcon item={isFile ? entry : FOLDER} className="shrink-0" />}
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      </div>
      {open ? <Children tree={tree} folder={entry} depth={depth + 1} /> : null}
    </>
  );
}

/** What is inside one that is open in the tree: its folders, and with `files` its files after them. They are only asked for once it is opened. */
function Children({ tree, folder, depth }: { tree: Tree; folder: FolderRef; depth: number }) {
  const list = useFileList(folder.rootSlug, folder.path);
  const entries = useMemo(
    () =>
      list.data?.items
        .filter((item) => (item.kind === "folder" ? !(tree.writable && item.readonly) : tree.files))
        .sort((a, b) => (a.kind === b.kind ? byName.compare(a.name, b.name) : a.kind === "folder" ? -1 : 1)),
    [list.data, tree.writable, tree.files]
  );
  const note = (text: string) => <span className="block truncate py-1 text-xs text-faint" style={{ paddingLeft: 24 + depth * INDENT }}>{text}</span>;

  if (!entries) return list.isError ? note(t("Couldn’t load")) : note(t("Loading"));
  if (entries.length === 0) return note(tree.files ? t("Nothing inside") : t("No folders inside"));
  return (
    <>
      {entries.slice(0, MAX_CHILDREN).map((item) => <Node key={item.path} tree={tree} entry={{ rootSlug: folder.rootSlug, path: item.path, kind: item.kind === "folder" ? "folder" : "file", name: nfc(item.name), type: item.type }} depth={depth} />)}
      {entries.length > MAX_CHILDREN ? note(tree.files ? t("{count} more item | {count} more items", { count: entries.length - MAX_CHILDREN }) : t("{count} more folder | {count} more folders", { count: entries.length - MAX_CHILDREN })) : null}
    </>
  );
}
