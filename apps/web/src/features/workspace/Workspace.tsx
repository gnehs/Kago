import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useRoots } from "@/api/hooks";
import { KagoLoading } from "@/components/kago/empty-state";
import { ExternalAppDialogHost } from "@/features/apps/ExternalAppDialog";
import { ExternalAppWindow } from "@/features/apps/ExternalAppWindow";
import { FileWindowView } from "@/features/files/FileWindow";
import { Shelf } from "@/features/shelves/Shelf";
import { useTaskToasts } from "@/features/tasks/taskToast";
import { useUploadToasts } from "@/features/tasks/uploadToast";
import { PreviewWindowView } from "@/features/files/PreviewWindow";
import { AppWindowView } from "@/features/windows/AppWindow";
import { useRecentStore } from "@/stores/recent";
import { loadSettings, useSettingsStore, wallpaperUrl } from "@/stores/settings";
import { activeFileWindow, activeWindowId, fileWindows, folderTitle, setCanvasSize, setRootNames, useWorkspaceStore } from "@/stores/workspace";
import type { Actor, Root } from "@/types/kago";
import { CommandPalette } from "./CommandPalette";
import { DesktopHome } from "./DesktopHome";
import { DesktopIcons } from "./DesktopIcons";
import { appRouteFromPath } from "./routes";
import { TopBar } from "./TopBar";
import { useRealtime } from "./useRealtime";
import { useShortcuts } from "./useShortcuts";
import { useWorkspaceSync } from "./useWorkspaceSync";

export function Workspace({ user }: { user: Actor }) {
  const roots = useRoots();
  const sync = useWorkspaceSync();
  const settingsReady = useSettingsStore((state) => state.hydrated);
  const location = useLocation();
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const isAdmin = user.role === "ADMIN";
  const rootList = roots.data ?? [];
  // Windows and tabs are named after their folders, which takes knowing what the locations are called before any is drawn, the top bar included.
  useMemo(() => setRootNames(roots.data ?? []), [roots.data]);

  // Folders are shown the way the account says, so nothing is drawn until that is known.
  useEffect(() => {
    useSettingsStore.setState({ hydrated: false });
    void loadSettings();
    useRecentStore.getState().signIn(user.id);
  }, [user.id]);

  // The browser's tab is named after the window in front, as a taskbar entry would be.
  const frontTitle = useWorkspaceStore((state) => {
    const front = activeFileWindow(state);
    if (front) return folderTitle(front.rootSlug, front.logicalPath);
    const id = activeWindowId(state);
    return [...state.appWindows, ...state.previewWindows].find((window) => window.id === id)?.title;
  });
  useEffect(() => {
    document.title = frontTitle ? `${frontTitle} — Kago` : "Kago";
    return () => {
      document.title = "Kago";
    };
  }, [frontTitle]);

  useRealtime(user.id, sync.onRemoteChange);
  useTaskToasts();
  useUploadToasts();
  useShortcuts({ enabled: !paletteOpen, onOpenPalette: openPalette });

  // Reserved /_kago/* URLs open the matching app window, then hand the URL back to the desktop.
  useEffect(() => {
    if (location.pathname === "/") return;
    const route = appRouteFromPath(location.pathname);
    if (route && (isAdmin || !route.adminOnly)) useWorkspaceStore.getState().openApp(route.app, route.section);
    navigate("/", { replace: true });
  }, [location.pathname, isAdmin, navigate]);

  return (
    <div className="kago-canvas flex h-full flex-col text-ink">
      <TopBar user={user} onOpenPalette={openPalette} />
      <main className="flex min-h-0 min-w-0 flex-1">
        {sync.isLoading || roots.isLoading || !settingsReady ? (
          <div className="flex-1"><KagoLoading /></div>
        ) : (
          <Canvas roots={rootList} user={user} onOpenPalette={openPalette} />
        )}
      </main>
      <CommandPalette open={paletteOpen} roots={rootList} isAdmin={isAdmin} onClose={() => setPaletteOpen(false)} />
      <ExternalAppDialogHost isAdmin={isAdmin} />
    </div>
  );
}

/** The desktop: shortcuts underneath, file, app and preview windows on top, and the workspace-level shelf. */
function Canvas({ roots, user, onOpenPalette }: { roots: Root[]; user: Actor; onOpenPalette: () => void }) {
  const windows = useWorkspaceStore(fileWindows);
  const appWindows = useWorkspaceStore((state) => state.appWindows);
  const previewWindows = useWorkspaceStore((state) => state.previewWindows);
  const wallpaper = useSettingsStore((state) => state.settings.wallpaper);
  const element = useRef<HTMLDivElement>(null);
  // Bumped on resize so canvas-relative children (the shelf) re-clamp.
  const [, setResizeTick] = useState(0);

  useEffect(() => {
    const node = element.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      // Unmounting reports a 0×0 box; refitting against that would shrink every window.
      if (!node.isConnected || node.clientWidth === 0 || node.clientHeight === 0) return;
      setCanvasSize(node.clientWidth, node.clientHeight);
      useWorkspaceStore.getState().refitWindows();
      setResizeTick((tick) => tick + 1);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Clipped rather than hidden: a window may hang over the edge, and anything that takes the focus in the part that
  // does would scroll a hidden box to show it, shifting the whole desktop with nothing to scroll it back.
  return (
    <div ref={element} data-wallpaper={wallpaper ? "" : undefined} className="group/canvas relative isolate min-w-0 flex-1 overflow-clip">
      {wallpaper ? <img key={wallpaper} alt="" aria-hidden draggable={false} src={wallpaperUrl(wallpaper)} className="pointer-events-none absolute inset-0 size-full object-cover select-none" /> : null}
      {/* On a phone the two lie under each other and scroll as one; anywhere wider the icons keep to the left edge. */}
      <div className="absolute inset-0 flex max-sm:flex-col max-sm:gap-4 max-sm:overflow-y-auto">
        <DesktopIcons roots={roots} isAdmin={user.role === "ADMIN"} />
        <DesktopHome roots={roots} onOpenPalette={onOpenPalette} />
      </div>
      {windows.map((window) => (
        <FileWindowView key={window.id} window={window} roots={roots} />
      ))}
      {appWindows.map((window) => (window.app === "external" ? <ExternalAppWindow key={window.id} window={window} /> : <AppWindowView key={window.id} window={window} roots={roots} user={user} />))}
      {previewWindows.map((window) => (
        <PreviewWindowView key={window.id} window={window} />
      ))}
      <Shelf />
    </div>
  );
}
