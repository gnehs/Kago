import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { CircleUserRound, Clock, Star, FileVideo, Fingerprint, Folder, HardDrive, Info, KeyRound, LayoutGrid, RefreshCw, ScrollText, Search, UserRound, UsersRound } from "lucide-react";
import { useEverywhereSearch, useExternalApps } from "@/api/hooks";
import { KagoLocationIcon } from "@/components/kago/app-icon";
import { KagoSpinner } from "@/components/kago/empty-state";
import { FileIcon } from "@/components/kago/file-icon";
import { KagoKbd } from "@/components/kago/kbd";
import { ExternalAppGlyph } from "@/components/kago/external-app-icon";
import { appHost, openExternalApp } from "@/features/apps/externalApps";
import { appIcons } from "@/features/windows/AppWindow";
import { baseName, displayPath, nfc, normalizeLogicalPath, parentPath } from "@/lib/paths";
import { cn, isConfirmEnter } from "@/lib/utils";
import { useRecentStore, type RecentFolder } from "@/stores/recent";
import { useSettingsStore } from "@/stores/settings";
import { activeFileWindow, useWorkspaceStore, type AppKind, type SettingsSection } from "@/stores/workspace";
import type { ExternalApp, FavoriteFolder, FileItem, Root } from "@/types/kago";
import { t } from "@/lib/i18n";

/** What the list is divided into, in the order it is shown. */
const groupLabels = { locations: t("Locations"), favorites: t("Favorites"), recent: t("Recent folders"), apps: t("Apps"), kago: "Kago", files: t("Files and folders") };

type Target = { key: string; group: keyof typeof groupLabels; label: string; hint: string; icon: ReactNode; open: () => void; /** Goes to the folder it is in, for a file. */ reveal?: () => void };

/** How many of the files found are listed. The best matches come first, so one further down is found sooner by typing more. */
const MAX_FILES = 40;

/** Everything that opens as an app window, so the palette reaches it even when the desktop is covered. */
const apps: Array<{ app: AppKind; section?: SettingsSection; label: string; icon: ReactNode; adminOnly?: boolean }> = [
  { app: "shares", label: t("Shares"), icon: appIcons.shares },
  { app: "trash", label: t("Trash"), icon: appIcons.trash },
  { app: "tasks", label: t("Tasks"), icon: appIcons.tasks },
  { app: "settings", section: "general", label: t("Settings"), icon: appIcons.settings },
  { app: "settings", section: "account", label: t("Account"), icon: <CircleUserRound /> },
  { app: "settings", section: "apps", label: t("Apps"), icon: <LayoutGrid /> },
  { app: "settings", section: "sync", label: t("Sync"), icon: <RefreshCw /> },
  { app: "settings", section: "convert", label: t("Auto-convert"), icon: <FileVideo /> },
  { app: "settings", section: "locations", label: t("Locations"), icon: <HardDrive />, adminOnly: true },
  { app: "settings", section: "users", label: t("Users"), icon: <UserRound />, adminOnly: true },
  { app: "settings", section: "groups", label: t("Groups"), icon: <UsersRound />, adminOnly: true },
  { app: "settings", section: "sso", label: t("Single sign-on"), icon: <Fingerprint />, adminOnly: true },
  { app: "settings", section: "permissions", label: t("Permissions"), icon: <KeyRound />, adminOnly: true },
  { app: "settings", section: "audit", label: t("Audit log"), icon: <ScrollText />, adminOnly: true },
  { app: "settings", section: "about", label: t("About"), icon: <Info /> }
];

function suggestions(query: string, roots: Root[], activeRootSlug: string | undefined, favorites: FavoriteFolder[], recent: RecentFolder[], isAdmin: boolean, externalApps: ExternalApp[]): Target[] {
  const trimmed = query.trim();
  const results = new Map<string, Target>();
  const pushFolder = (rootSlug: string, logicalPath: string, label: string, icon: ReactNode, group: Target["group"] = "locations") => {
    const key = `${rootSlug}:${logicalPath}`;
    if (results.has(key)) return;
    const rootName = roots.find((root) => root.slug === rootSlug)?.name ?? rootSlug;
    // The location itself is already named by its label.
    results.set(key, { key, group, label, hint: logicalPath === "/" ? "" : displayPath(rootName, logicalPath), icon, open: () => useWorkspaceStore.getState().openWindow({ rootSlug, logicalPath }) });
  };
  const pushPath = (root: Root, rawPath: string) => {
    const logicalPath = normalizeLogicalPath(rawPath);
    if (!logicalPath) return;
    if (logicalPath === "/") pushFolder(root.slug, "/", root.name, <KagoLocationIcon slug={root.slug} remote={root.provider !== "local"} />);
    else pushFolder(root.slug, logicalPath, baseName(logicalPath), <Folder />);
  };

  // "photos:/2026" opens a path inside a root; "/2026" resolves against the active window's root.
  const colon = trimmed.indexOf(":");
  // A location goes by its name; its slug, which nobody sees, still works.
  const named = nfc(trimmed.slice(0, Math.max(0, colon)).trim()).toLowerCase();
  const explicitRoot = colon > 0 ? (roots.find((root) => root.slug === named) ?? roots.find((root) => nfc(root.name).toLowerCase() === named)) : undefined;
  if (explicitRoot) pushPath(explicitRoot, trimmed.slice(colon + 1));
  const activeRoot = roots.find((root) => root.slug === activeRootSlug);
  if (activeRoot && trimmed.startsWith("/")) pushPath(activeRoot, trimmed);

  const lower = nfc(trimmed).toLowerCase();
  for (const root of roots) {
    if (!lower || root.name.toLowerCase().includes(lower) || root.slug.includes(lower)) pushPath(root, "/");
  }
  // Favorites, then recently visited folders, fill in below the roots, filtered by the same query.
  for (const folder of favorites) {
    const root = roots.find((entry) => entry.slug === folder.rootSlug);
    if (!root) continue;
    const label = folder.path === "/" ? root.name : baseName(folder.path);
    if (!lower || label.toLowerCase().includes(lower)) pushFolder(folder.rootSlug, folder.path, label, <Star />, "favorites");
  }
  for (const folder of recent) {
    const label = baseName(folder.path);
    if (!roots.some((root) => root.slug === folder.rootSlug)) continue;
    if (!lower || label.toLowerCase().includes(lower)) pushFolder(folder.rootSlug, folder.path, label, <Clock />, "recent");
  }
  // The other services on the desktop are places to go as well; they open in a tab of their own.
  for (const item of externalApps) {
    if (lower && !item.name.toLowerCase().includes(lower)) continue;
    results.set(`external:${item.id}`, { key: `external:${item.id}`, group: "apps", label: item.name, hint: appHost(item), icon: <ExternalAppGlyph icon={item.icon} />, open: () => openExternalApp(item) });
  }
  for (const item of apps) {
    if ((item.adminOnly && !isAdmin) || (lower && !item.label.toLowerCase().includes(lower))) continue;
    const key = `app:${item.app}:${item.section ?? ""}`;
    results.set(key, { key, group: "kago", label: item.label, hint: item.section && item.section !== "general" ? t("Settings") : "", icon: item.icon, open: () => useWorkspaceStore.getState().openApp(item.app, item.section) });
  }
  return [...results.values()];
}

/** The files and folders found, those whose name begins with what was typed first, then the shortest names. */
function foundFiles(found: Array<{ rootSlug: string; item: FileItem }>, roots: Root[], typed: string, listed: Set<string>): Target[] {
  const starts = (item: FileItem) => (nfc(item.name).toLowerCase().startsWith(typed) ? 0 : 1);
  return found
    .filter(({ rootSlug, item }) => !listed.has(`${rootSlug}:${item.path}`))
    .sort((a, b) => starts(a.item) - starts(b.item) || a.item.name.length - b.item.name.length)
    .slice(0, MAX_FILES)
    .map(({ rootSlug, item }) => {
      const store = useWorkspaceStore.getState;
      const parent = parentPath(item.path);
      const reveal = () => {
        const before = new Set(store().windows.map((window) => window.id));
        store().openWindow({ rootSlug, logicalPath: parent });
        const opened = store().windows.find((window) => !before.has(window.id));
        if (opened) store().selectItems(opened.id, [item.path]);
      };
      return {
        key: `${rootSlug}:${item.path}`,
        group: "files",
        label: nfc(item.name),
        hint: displayPath(roots.find((root) => root.slug === rootSlug)?.name ?? rootSlug, parent),
        icon: <FileIcon item={item} />,
        open: () => (item.kind === "folder" ? store().openWindow({ rootSlug, logicalPath: item.path }) : store().openPreview(rootSlug, item)),
        reveal
      };
    });
}

/** The label of a row, with the part that was typed set a little heavier, so the eye finds why it is listed. */
function Matched({ label, query }: { label: string; query: string }) {
  const at = query ? label.toLowerCase().indexOf(query) : -1;
  if (at < 0) return label;
  return (
    <>
      {label.slice(0, at)}
      <mark className="bg-transparent font-semibold text-inherit">{label.slice(at, at + query.length)}</mark>
      {label.slice(at + query.length)}
    </>
  );
}

export function CommandPalette({ open, roots, isAdmin, onClose }: { open: boolean; roots: Root[]; isAdmin: boolean; onClose: () => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="kago-pop fixed inset-0 z-[900] bg-overlay" />
        <Dialog.Popup aria-label={t("Quick open")} className="kago-pop fixed top-[15vh] left-1/2 z-[900] flex max-h-[min(520px,calc(85vh-16px))] w-[min(620px,calc(100vw-32px))] -translate-x-1/2 flex-col kago-glass overflow-hidden rounded-lg outline-none">
          {/* What was typed belongs to one opening: the next one starts empty. */}
          <Palette roots={roots} isAdmin={isAdmin} onClose={onClose} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Palette({ roots, isAdmin, onClose }: { roots: Root[]; isAdmin: boolean; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const activeRootSlug = useWorkspaceStore((state) => activeFileWindow(state)?.rootSlug);
  const recent = useRecentStore((state) => state.folders);
  const favorites = useSettingsStore((state) => state.favorites);
  const externalApps = useExternalApps().data;
  const typed = nfc(query.trim()).toLowerCase();
  // The disks are searched once typing pauses, and not for one letter, which nearly every name has. A path is not a name to look for.
  const searchable = (typed.length > 1 || /[^\x00-\x7f]/.test(typed)) && !/[/:]/.test(typed);
  const [searched, setSearched] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearched(searchable ? typed : ""), searchable ? 220 : 0);
    return () => clearTimeout(timer);
  }, [typed, searchable]);
  // A remote has to be read through over the network for every search, so those are searched from their own window.
  const local = useMemo(() => roots.filter((root) => root.provider === "local").map((root) => root.slug), [roots]);
  const found = useEverywhereSearch(local, searchable ? searched : "");
  const searching = searchable && (searched !== typed || found.pending);
  const items = useMemo(() => {
    const places = suggestions(query, roots, activeRootSlug, favorites, recent, isAdmin, externalApps ?? []);
    return [...places, ...(searchable ? foundFiles(found.items, roots, typed, new Set(places.map((place) => place.key))) : [])];
  }, [query, typed, searchable, found.items, roots, activeRootSlug, favorites, recent, isAdmin, externalApps]);

  function open(target: Target | undefined, reveal = false) {
    if (!target) return;
    (reveal ? (target.reveal ?? target.open) : target.open)();
    onClose();
  }

  const list = useRef<HTMLUListElement>(null);
  /** Set when the choice was moved with the keyboard, which is when it has to be brought into sight. */
  const follow = useRef(false);

  function choose(next: (current: number) => number) {
    follow.current = true;
    setIndex(next);
  }

  // The list is longer than the panel. The pointer only ever chooses what is already in sight, so it never scrolls.
  useLayoutEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    // The first row takes its heading along, so going back to the top shows the top.
    if (index === 0) list.current?.scrollTo({ top: 0 });
    else list.current?.querySelector(`[data-row="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  return (
    <>
      <label className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4.5">
        <Search className="size-5 text-muted" />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="kago-palette-list"
          aria-activedescendant={items[index] ? `kago-palette-${index}` : undefined}
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-faint"
          placeholder={t("Search files, folders and settings")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            const count = items.length;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              if (count) choose((current) => (current + step + count) % count);
            }
            // Home and End move the caret while there is text to move it in.
            if ((event.key === "Home" || event.key === "End") && !query && count) {
              event.preventDefault();
              choose(() => (event.key === "Home" ? 0 : count - 1));
            }
            if (isConfirmEnter(event)) {
              event.preventDefault();
              open(items[index], event.metaKey || event.ctrlKey);
            }
          }}
        />
        {searching ? <KagoSpinner /> : null}
      </label>
      <ul ref={list} id="kago-palette-list" role="listbox" aria-label={t("Quick open")} className="m-0 min-h-0 flex-1 scroll-fade list-none scroll-py-9 overflow-y-auto overscroll-contain p-2 select-none">
        {items.length === 0 ? <li className="px-3 py-8 text-center text-muted">{searching ? t("Searching…") : t("Nothing to open")}</li> : null}
        {items.map((item, itemIndex) => (
          <Fragment key={item.key}>
            {item.group !== items[itemIndex - 1]?.group ? <li role="presentation" className="px-3 pt-3 pb-1.5 text-xs font-medium text-muted first:pt-1.5">{groupLabels[item.group]}</li> : null}
            <li role="presentation">
              <button
                id={`kago-palette-${itemIndex}`}
                role="option"
                aria-selected={itemIndex === index}
                data-row={itemIndex}
                tabIndex={-1}
                className={cn("flex h-9 w-full items-center gap-3 rounded-md px-3 text-left outline-none [&>.lucide:not([style])]:text-muted pointer-coarse:h-11", itemIndex === index && "kago-highlight")}
                onMouseMove={() => itemIndex !== index && setIndex(itemIndex)}
                onClick={(event) => open(item, event.metaKey || event.ctrlKey)}
              >
                {item.icon}
                <span className="min-w-0 flex-1 truncate"><Matched label={item.label} query={typed} /></span>
                <span className="max-w-[50%] truncate text-xs text-muted">{item.hint}</span>
              </button>
            </li>
          </Fragment>
        ))}
        {searchable && !searching && found.failed ? <li className="px-3 py-2 text-xs text-muted">{t("Some locations couldn’t be searched")}</li> : null}
        {searchable && local.length < roots.length ? <li className="px-3 py-2 text-xs text-muted">{t("Remote locations are searched from their own window")}</li> : null}
      </ul>
      {/* The keys are of no use on a screen that is touched. */}
      <footer className="hidden h-10 shrink-0 items-center gap-4 border-t border-line px-4.5 text-xs text-muted pointer-fine:flex">
        <span className="flex items-center gap-1.5"><KagoKbd>↑</KagoKbd><KagoKbd>↓</KagoKbd>{t("to move")}</span>
        <span className="flex items-center gap-1.5"><KagoKbd>↩</KagoKbd>{t("to open")}</span>
        <span className="flex items-center gap-1.5"><KagoKbd>⌘↩</KagoKbd>{t("to show in its folder")}</span>
        <span className="ml-auto flex items-center gap-1.5"><KagoKbd>esc</KagoKbd>{t("to close")}</span>
      </footer>
    </>
  );
}
