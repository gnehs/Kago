import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { KagoLocationIcon, KagoLocationTile } from "@/components/kago/app-icon";
import { FileIcon } from "@/components/kago/file-icon";
import { baseName, displayPath } from "@/lib/paths";
import { useRecentStore } from "@/stores/recent";
import { useSettingsStore } from "@/stores/settings";
import { useWorkspaceStore } from "@/stores/workspace";
import type { FavoriteFolder, Root } from "@/types/kago";
import { t } from "@/lib/i18n";

const FOLDER = { kind: "folder", type: "", name: "" } as const;

const open = ({ rootSlug, path }: FavoriteFolder) => useWorkspaceStore.getState().openWindow({ rootSlug, logicalPath: path });

/**
 * What the desktop holds while no window is on it: a place to type where to go, every location, and the folders
 * kept at hand or lately been in. It gives way as soon as a window is opened, so it is never read around one.
 */
export function DesktopHome({ roots, onOpenPalette }: { roots: Root[]; onOpenPalette: () => void }) {
  const clear = useWorkspaceStore((state) => [...state.windows, ...state.appWindows, ...state.previewWindows].every((window) => window.minimized));
  const allFavorites = useSettingsStore((state) => state.favorites);
  const allRecent = useRecentStore((state) => state.folders);
  if (!clear || roots.length === 0) return null;

  const known = (folder: FavoriteFolder) => roots.some((root) => root.slug === folder.rootSlug);
  const favorites = allFavorites.filter(known).slice(0, 6);
  // A favorite is already named on its own list.
  const recent = allRecent.filter((folder) => known(folder) && !favorites.some((favorite) => favorite.rootSlug === folder.rootSlug && favorite.path === folder.path));

  return (
    <div className="kago-home min-w-0 flex-1 px-4 pb-8 sm:overflow-y-auto sm:pr-36 sm:pl-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-8 pt-2 sm:pt-[max(2rem,9vh)]">
        <button type="button" className="kago-card flex h-13 w-full items-center gap-3 rounded-lg px-4 text-left text-[15px] text-muted shadow-window outline-none hover:text-ink focus-ring" onClick={onOpenPalette}>
          <Search className="size-5" />
          <span className="min-w-0 flex-1 truncate">{t("Search files, folders and settings")}</span>
          <kbd className="font-sans text-xs pointer-coarse:hidden">⌘K</kbd>
        </button>

        <HomeSection title={t("Locations")}>
          <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 md:grid-cols-3">
            {roots.map((root) => (
              <li key={root.id} className="flex min-w-0">
                <button type="button" className="kago-card kago-lift flex min-w-0 flex-1 items-center gap-3 rounded-lg p-3 text-left outline-none focus-ring" onClick={() => open({ rootSlug: root.slug, path: "/" })}>
                  <KagoLocationTile slug={root.slug} remote={root.provider !== "local"} className="size-11" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-semibold">{root.name}</span>
                    <span className="truncate text-xs text-muted">
                      {root.provider === "local" ? t("On this server") : t("Remote")}
                      {root.readonly ? ` · ${t("Read-only")}` : ""}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </HomeSection>

        {favorites.length + recent.length > 0 ? (
          <div className="grid gap-x-6 gap-y-8 md:grid-cols-2">
            {favorites.length > 0 ? <HomeSection title={t("Favorites")}><FolderRows folders={favorites} roots={roots} /></HomeSection> : null}
            {recent.length > 0 ? <HomeSection title={t("Recent folders")}><FolderRows folders={recent} roots={roots} /></HomeSection> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The heading lies on the desktop itself, so over a picture it carries its own contrast, as an icon's name does. */
function HomeSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <h2 className="m-0 px-1 text-sm font-semibold group-data-[wallpaper]/canvas:text-white group-data-[wallpaper]/canvas:[text-shadow:0_1px_3px_rgb(0_0_0/0.85)]">{title}</h2>
      {children}
    </section>
  );
}

function FolderRows({ folders, roots }: { folders: FavoriteFolder[]; roots: Root[] }) {
  return (
    <ul className="kago-card m-0 flex list-none flex-col rounded-lg p-1.5">
      {folders.map((folder) => {
        const root = roots.find((entry) => entry.slug === folder.rootSlug)!;
        return (
          <li key={`${folder.rootSlug}:${folder.path}`} className="flex">
            <button type="button" title={displayPath(root.name, folder.path)} className="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2.5 text-left outline-none hover:bg-hover focus-ring pointer-coarse:h-11" onClick={() => open(folder)}>
              {folder.path === "/" ? <KagoLocationIcon slug={root.slug} remote={root.provider !== "local"} /> : <FileIcon item={FOLDER} />}
              <span className="min-w-0 flex-1 truncate">{folder.path === "/" ? root.name : baseName(folder.path)}</span>
              {folder.path === "/" ? null : <span className="max-w-[45%] truncate text-xs text-muted">{root.name}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
