import { useState } from "react";
import { ArrowUp, ChevronDown, CircleUserRound, Info, ListChecks, LogOut, Search, Settings, X } from "lucide-react";
import { api } from "@/api/client";
import { useRoots, useTasks } from "@/api/hooks";
import { avatarUrl, KagoAvatar } from "@/components/kago/avatar";
import { KagoEmptyState } from "@/components/kago/empty-state";
import { KagoIconButton } from "@/components/kago/icon-button";
import { KagoDropdownMenu, KagoMenuItem } from "@/components/kago/menu";
import { KagoPopover } from "@/components/kago/popover";
import { KagoProgressRing } from "@/components/kago/progress-ring";
import { KagoTooltip } from "@/components/kago/tooltip";
import { Button } from "@/components/ui/button";
import { KagoLocationIcon } from "@/components/kago/app-icon";
import { BrandMark } from "@/components/kago/brand-mark";
import { markSignedOut } from "@/features/auth/sso";
import { UploadsNote } from "@/features/tasks/UploadRow";
import { WorkRow, workKey } from "@/features/tasks/WorkRow";
import { taskFraction, useShownTasks, workCountLabel } from "@/features/tasks/taskUtils";
import { useClearFinishedTasks } from "@/features/tasks/useClearFinishedTasks";
import { groupWork, workSummary } from "@/lib/workModel";
import { displayPath } from "@/lib/paths";
import { useCompact } from "@/lib/useCompact";
import { cn } from "@/lib/utils";
import { ExternalAppGlyph } from "@/components/kago/external-app-icon";
import { FileIcon } from "@/components/kago/file-icon";
import { appIcons } from "@/features/windows/AppWindow";
import { useUploadStore } from "@/stores/uploads";
import { activeWindowId, fileWindows, folderTitle, minimizeWindows, requestCloseWindow, useWorkspaceStore, type AppWindow, type ExternalWindow, type PreviewWindow } from "@/stores/workspace";
import type { Actor, FileWindow } from "@/types/kago";
import { t } from "@/lib/i18n";

/** The workspace's only chrome: open windows on the left, status and account on the right. */
export function TopBar({ user, onOpenPalette }: { user: Actor; onOpenPalette: () => void }) {
  const windows = useWorkspaceStore(fileWindows);
  const appWindows = useWorkspaceStore((state) => state.appWindows);
  const previewWindows = useWorkspaceStore((state) => state.previewWindows);
  const focusedId = useWorkspaceStore(activeWindowId);
  const ordered = [...windows, ...appWindows, ...previewWindows].sort((a, b) => a.createdAt - b.createdAt);
  const anyVisible = ordered.some((window) => !window.minimized);
  const windowPlace = useWindowPlace();
  const compact = useCompact();

  /** Taskbar behaviour: restore or focus a window, or minimize it when it is already in front. */
  function activate(window: { id: string }) {
    const store = useWorkspaceStore.getState();
    if (window.id === focusedId) {
      minimizeWindows([window.id]);
      return;
    }
    store.updateWindow(window.id, { minimized: false });
    store.focusWindow(window.id);
  }

  /** Clears the desktop by minimizing everything, or brings it all back when already clear. */
  function toggleDesktop() {
    if (anyVisible) {
      minimizeWindows(ordered.filter((window) => !window.minimized).map((window) => window.id));
      return;
    }
    const store = useWorkspaceStore.getState();
    for (const window of ordered) store.updateWindow(window.id, { minimized: false });
    const front = [...ordered].sort((a, b) => b.zIndex - a.zIndex)[0];
    if (front) store.focusWindow(front.id);
  }

  return (
    <header className="kago-topbar z-[1] flex h-11 shrink-0 items-center gap-1 pr-2 pl-3 pointer-coarse:h-13">
      <KagoTooltip label={anyVisible ? t("Show desktop") : t("Restore all windows")}>
        <button aria-label="Kago" className="flex h-7 shrink-0 items-center gap-2 rounded-md pr-2.5 pl-1.5 font-semibold outline-none kago-flat focus-ring pointer-coarse:h-9 max-sm:pr-1.5" onClick={toggleDesktop}>
          <BrandMark className="size-5" />
          <span className="max-sm:hidden">Kago</span>
        </button>
      </KagoTooltip>

      {/* Held upright, a phone has room for the name of one window: the rest are a tap away, in a list as wide as the screen. */}
      {compact ? (
        <div className="flex min-w-0 flex-1 px-1">
          <WindowSwitcher windows={ordered} focusedId={focusedId} anyVisible={anyVisible} onToggleDesktop={toggleDesktop} />
        </div>
      ) : (
        <nav aria-label={t("Open windows")} className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-hidden px-1">
          {ordered.map((window) => (
            <KagoTooltip key={window.id} label={windowPlace(window)}>
              <button
                data-dock={window.id}
                aria-pressed={window.id === focusedId}
                className={cn(
                  "flex h-7.5 max-w-44 min-w-0 items-center gap-2 rounded-md px-2.5 outline-none focus-ring pointer-coarse:h-9",
                  window.id === focusedId ? "kago-raised font-medium" : "kago-flat text-muted",
                  window.minimized && "text-muted [&_svg]:grayscale [&_img]:grayscale"
                )}
                onClick={() => activate(window)}
              >
                <WindowIcon window={window} />
                <span className="truncate">{windowTitle(window)}</span>
              </button>
            </KagoTooltip>
          ))}
        </nav>
      )}

      {/* All alike: a flat glyph as large as the others, and as far from the end of the bar as from its top and foot. */}
      <KagoIconButton label={t("Quick open (⌘K)")} className="size-7 pointer-coarse:size-9" onClick={onOpenPalette}><Search /></KagoIconButton>
      <TaskStatus />
      <UserMenu user={user} />
    </header>
  );
}

type OpenWindow = FileWindow | AppWindow | ExternalWindow | PreviewWindow;

/** The name a window goes by on the bar. */
const windowTitle = (window: OpenWindow) => ("rootSlug" in window ? folderTitle(window.rootSlug, window.logicalPath) : window.title);

function WindowIcon({ window }: { window: OpenWindow }) {
  const roots = useRoots().data;
  if ("app" in window) return window.app === "external" ? <ExternalAppGlyph icon={window.external.icon} /> : appIcons[window.app];
  if ("preview" in window) return <FileIcon item={window.preview.item} />;
  if (window.logicalPath === "/") return <KagoLocationIcon slug={window.rootSlug} remote={roots?.find((root) => root.slug === window.rootSlug)?.provider !== "local"} />;
  return <FileIcon item={{ kind: "folder", type: "", name: "" }} />;
}

/** Where a window stands, spelled out: the whole path of a folder or a file, the title of anything else. */
function useWindowPlace() {
  const roots = useRoots().data;
  const rootName = (slug: string) => roots?.find((root) => root.slug === slug)?.name ?? slug;
  return (window: OpenWindow) => ("rootSlug" in window ? displayPath(rootName(window.rootSlug), window.logicalPath) : "preview" in window ? displayPath(rootName(window.preview.rootSlug), window.preview.item.path) : window.title);
}

/**
 * The open windows on a phone: the one in front by name, and how many there are, as a browser counts its tabs.
 * Its list brings any of them to the front or closes it; the desktop is shown and brought back from its foot.
 */
function WindowSwitcher({ windows, focusedId, anyVisible, onToggleDesktop }: { windows: OpenWindow[]; focusedId: string | null; anyVisible: boolean; onToggleDesktop: () => void }) {
  const [open, setOpen] = useState(false);
  const windowPlace = useWindowPlace();
  const front = anyVisible ? windows.find((window) => window.id === focusedId) : undefined;
  if (windows.length === 0) return null;

  function bringForward(window: OpenWindow) {
    const store = useWorkspaceStore.getState();
    store.updateWindow(window.id, { minimized: false });
    store.focusWindow(window.id);
    setOpen(false);
  }

  return (
    <KagoPopover
      label={t("Open windows")}
      open={open}
      onOpenChange={setOpen}
      wide
      raised={Boolean(front)}
      align="start"
      sideOffset={10}
      className="max-w-full min-w-0 pointer-coarse:h-9"
      panelClassName="flex w-80 flex-col gap-2"
      panel={
        <>
          <header className="flex h-6 shrink-0 items-center px-1.5">
            <h2 className="m-0 min-w-0 flex-1 truncate font-semibold">{t("Open windows")}</h2>
          </header>
          <ul className="flex max-h-[60dvh] scroll-fade flex-col gap-1 overflow-y-auto">
            {windows.map((window) => (
              <li key={window.id} className={cn("flex items-center gap-1 rounded-md pr-1", window.id === front?.id ? "bg-idle" : "hover:bg-hover")}>
                <button
                  data-dock={window.id}
                  aria-current={window.id === front?.id ? "true" : undefined}
                  className={cn("flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-md pl-2.5 text-left outline-none focus-ring", window.minimized && "text-muted [&_svg]:grayscale [&_img]:grayscale")}
                  onClick={() => bringForward(window)}
                >
                  <span className="flex shrink-0 [&_svg]:size-5"><WindowIcon window={window} /></span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{windowTitle(window)}</span>
                    {windowPlace(window) === windowTitle(window) ? null : <span className="truncate text-xs text-muted">{windowPlace(window)}</span>}
                  </span>
                </button>
                <KagoTooltip label={t("Close window")}>
                  <button aria-label={t("Close window")} className="kago-hit-slop flex size-8 shrink-0 items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-ink focus-ring" onClick={() => void requestCloseWindow(window.id)}>
                    <X className="size-4" />
                  </button>
                </KagoTooltip>
              </li>
            ))}
          </ul>
          <Button
            onClick={() => {
              setOpen(false);
              onToggleDesktop();
            }}
          >
            {anyVisible ? t("Show desktop") : t("Restore all windows")}
          </Button>
        </>
      }
    >
      {front ? <span className="flex shrink-0"><WindowIcon window={front} /></span> : null}
      <span className="min-w-0 truncate">{front ? windowTitle(front) : t("Desktop")}</span>
      <ChevronDown className="size-3.5 shrink-0 text-muted" />
      {/* How many windows are open, in a box the way a phone's browser counts its tabs. */}
      <span aria-label={t("{count} window | {count} windows", { count: windows.length })} className="ml-0.5 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[5px] border-[1.5px] border-current px-1 text-[11px] leading-none font-semibold text-muted tabular-nums">
        {windows.length}
      </span>
    </KagoPopover>
  );
}

/** Who is signed in, at the far end of the bar: their picture, and behind it what belongs to the account. */
function UserMenu({ user }: { user: Actor }) {
  const name = user.displayName || user.email;
  const picture = avatarUrl(user.id, user.avatar);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    markSignedOut();
    location.assign("/");
  }

  return (
    <KagoDropdownMenu
      label={t("Account")}
      className="size-7 pointer-coarse:size-9"
      // Clear of the bar, as the tasks beside it are.
      sideOffset={10}
      menu={
        <>
          <div className="flex max-w-64 items-center gap-2.5 px-2 pt-1.5 pb-3.5">
            <KagoAvatar name={name} picture={picture} className="size-9 text-sm" />
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{user.displayName}</span>
              <span className="truncate text-xs text-muted">{user.email}</span>
            </div>
          </div>
          <KagoMenuItem icon={<CircleUserRound />} onClick={() => useWorkspaceStore.getState().openApp("settings", "account")}>{t("Account")}</KagoMenuItem>
          <KagoMenuItem icon={<Settings />} onClick={() => useWorkspaceStore.getState().openApp("settings")}>{t("Settings")}</KagoMenuItem>
          <KagoMenuItem icon={<Info />} onClick={() => useWorkspaceStore.getState().openApp("settings", "about")}>{t("About")}</KagoMenuItem>
          <KagoMenuItem icon={<LogOut />} onClick={() => void logout()}>{t("Sign out")}</KagoMenuItem>
        </>
      }
    >
      <KagoAvatar name={name} picture={picture} className="size-5.5 text-[11px] ring-0 pointer-coarse:size-6" />
    </KagoDropdownMenu>
  );
}

/**
 * All the work under way, uploads and tasks alike, in one button: a ring that fills as the work goes, and how many
 * pieces there are. While this tab uploads, an arrow says so, since closing the tab would stop it. The popover
 * lists the latest of it without leaving the desktop. With nothing under way, waiting or gone wrong there is no
 * button; what has finished is in the tasks window, which quick open leads to.
 */
function TaskStatus() {
  const tasks = useTasks();
  const uploads = useUploadStore((state) => state.uploads);
  const clear = useClearFinishedTasks();
  const [open, setOpen] = useState(false);
  const all = useShownTasks(tasks.data ?? []);
  const summary = workSummary(all, uploads, taskFraction);
  const count = summary.running + summary.waiting;
  // The same order as the tasks window: what is under way or needs a look, the queue, then what finished.
  const { pinned, queue, finished } = groupWork(all, uploads);
  const visible = [...pinned, ...queue, ...finished].slice(0, 5);
  const counted = workCountLabel(summary);
  const label = counted ?? t("Tasks");

  // Open, it stays until it is closed, or the panel would go from under the pointer as the last of the work ends.
  if (pinned.length + queue.length === 0 && !open) return null;

  return (
    <KagoPopover
      label={label}
      open={open}
      onOpenChange={setOpen}
      className={cn("h-7 w-7 [interpolate-size:allow-keywords] transition-[width] duration-300 ease-out pointer-coarse:h-9 pointer-coarse:w-9", count > 0 && "w-auto gap-1 rounded-full pr-2 pl-1.5 text-accent hover:text-accent pointer-coarse:w-auto")}
      // It hangs a little below the bar rather than from its edge, and keeps off the side of the screen.
      sideOffset={10}
      // Nothing is ruled across the glass: a line drawn on it is lighter than what shows through and reads as a scratch. Each task is a card of its own, and space sets the rest apart.
      panelClassName="flex w-80 flex-col gap-2"
      panel={
        <>
          <header className="flex h-6 shrink-0 items-center gap-2 px-1.5">
            <h2 className="m-0 min-w-0 flex-1 truncate font-semibold">{t("Tasks")}</h2>
            {counted ? <span className="shrink-0 text-xs text-muted">{counted}</span> : null}
          </header>
          {summary.uploading > 0 ? <UploadsNote /> : null}
          {visible.length === 0 ? (
            <KagoEmptyState className="px-4 pt-2 pb-4" icon={<ListChecks />} title={t("No tasks right now")} />
          ) : (
            <div className="flex max-h-96 scroll-fade flex-col gap-1.5 overflow-y-auto">
              {visible.map((work) => <WorkRow key={workKey(work)} work={work} position={queue.indexOf(work) + 1} />)}
            </div>
          )}
          {/* What can be pressed is a button, raised like any other; a line of text here read as one more remark. */}
          <footer className="flex shrink-0 gap-2">
            <Button
              className="min-w-0 flex-1"
              onClick={() => {
                setOpen(false);
                useWorkspaceStore.getState().openApp("tasks");
              }}
            >
              {t("See all tasks")}
            </Button>
            {finished.length > 0 ? (
              <Button className="min-w-0 flex-1" onClick={() => void clear()}>
                {t("Clear finished")}
              </Button>
            ) : null}
          </footer>
        </>
      }
    >
      {count > 0 ? (
        <>
          {/* A ring that fills as the work goes, not one that turns for as long as there is any. */}
          <KagoProgressRing className="shrink-0" value={summary.progress} />
          <span className="text-xs font-medium tabular-nums">{count}</span>
          {summary.uploading > 0 ? <ArrowUp className="size-3.5! shrink-0" aria-hidden /> : null}
        </>
      ) : (
        <ListChecks />
      )}
    </KagoPopover>
  );
}
