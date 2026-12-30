import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { keys } from "@/api/keys";
import { AppWindow, Copy, ExternalLink, HardDrive, Pencil, Plus, Server, Trash2 } from "lucide-react";
import { api } from "@/api/client";
import { useExternalApps } from "@/api/hooks";
import { Button } from "@/components/ui/button";
import { KagoAppIcon } from "@/components/kago/app-icon";
import { KagoContextMenu, KagoMenuItem, KagoMenuSeparator } from "@/components/kago/menu";
import { editExternalApp } from "@/features/apps/ExternalAppDialog";
import { ExternalAppIcon } from "@/components/kago/external-app-icon";
import { appHref, openExternalApp, openInNewTab, removeExternalApp } from "@/features/apps/externalApps";
import { cn, copyText } from "@/lib/utils";
import { useWorkspaceStore } from "@/stores/workspace";
import type { ExternalApp, Root } from "@/types/kago";
import { t } from "@/lib/i18n";
import { useDragOrder } from "./useDragOrder";
import { run } from "@/lib/run";

/**
 * Desktop shortcuts: the places you go to. They sit underneath every window.
 * Files stands for every location: which of them a window shows is picked in the window, from the tree down its side.
 * After Kago's own come the other services of the machine, each a link that opens in a tab of its own.
 */
export function DesktopIcons({ roots, isAdmin }: { roots: Root[]; isAdmin: boolean }) {
  const store = useWorkspaceStore.getState;
  const queryClient = useQueryClient();
  const apps = useExternalApps().data ?? [];
  // The shortcuts can be dragged into another order. It is shown at once and kept for this person alone.
  const reorder = useDragOrder(
    apps.map((app) => app.id),
    (ids) => {
      queryClient.setQueryData<ExternalApp[]>(["external-apps"], (current) => current && ids.flatMap((id) => current.find((app) => app.id === id) ?? []));
      void run(() => api("/api/external-apps/order", { method: "PUT", body: JSON.stringify({ ids }) }), t("Couldn’t save the order")).finally(() => queryClient.invalidateQueries({ queryKey: keys.externalApps() }));
    }
  );
  const shown = reorder.order.flatMap((id) => apps.find((app) => app.id === id) ?? []);
  // A new window starts in a location on this machine when there is one: it answers at once and is always there.
  const home = roots.find((root) => root.provider === "local") ?? roots[0];
  const openNew = (root: Root) => store().openWindow({ rootSlug: root.slug, logicalPath: "/" });
  // A plain click goes back to the file window that was in front; a new one opens only when there is none.
  const showFiles = (root: Root) => {
    if (!store().showFiles()) openNew(root);
  };

  return (
    <div className="flex shrink-0 gap-1 p-4 max-sm:grid max-sm:grid-cols-4 max-sm:gap-0 max-sm:px-2 max-sm:pb-0 sm:h-full sm:flex-col sm:flex-wrap sm:content-start">
      {home ? (
        <KagoContextMenu
          menu={
            <>
              <KagoMenuItem icon={<ExternalLink />} onClick={() => openNew(home)}>{t("Open in new window")}</KagoMenuItem>
              <KagoMenuSeparator />
              {roots.map((root) => (
                <KagoMenuItem key={root.id} icon={root.provider === "local" ? <HardDrive /> : <Server />} onClick={() => store().openRoot(root)}>{root.name}</KagoMenuItem>
              ))}
            </>
          }
        >
          <DesktopIcon
            icon={GLYPHS.files}
            tone="var(--kago-app-1)"
            label={t("Files")}
            onClick={(event) => (event.metaKey || event.ctrlKey ? openNew(home) : showFiles(home))}
            onAuxClick={(event) => event.button === 1 && openNew(home)}
          />
        </KagoContextMenu>
      ) : null}
      <DesktopIcon icon={GLYPHS.shares} tone="var(--kago-app-share)" label={t("Shares")} onClick={() => store().openApp("shares")} />
      <DesktopIcon icon={GLYPHS.trash} tone="var(--kago-app-trash)" label={t("Trash")} onClick={() => store().openApp("trash")} />
      {shown.map((app) => (
        <KagoContextMenu
          key={app.id}
          // The one being dragged rides above the others, which do not answer to the pointer passing over them.
          className={cn("touch-none data-[dragging]:relative data-[dragging]:z-10 data-[dragging]:cursor-grabbing data-[dragging]:opacity-90", reorder.draggingId && "pointer-events-none data-[dragging]:pointer-events-auto")}
          {...reorder.item(app.id)}
          menu={
            <>
              {app.embed ? <KagoMenuItem icon={<AppWindow />} onClick={() => openExternalApp(app)}>{t("Open")}</KagoMenuItem> : null}
              <KagoMenuItem icon={<ExternalLink />} onClick={() => openInNewTab(app)}>{t("Open in new tab")}</KagoMenuItem>
              <KagoMenuItem icon={<Copy />} onClick={() => void run(() => copyText(app.url))}>{t("Copy address")}</KagoMenuItem>
              <KagoMenuSeparator />
              {app.editable ? (
                <>
                  <KagoMenuItem icon={<Pencil />} onClick={() => editExternalApp(app)}>{t("Edit…")}</KagoMenuItem>
                  <KagoMenuItem icon={<Trash2 />} destructive onClick={() => void removeExternalApp(queryClient, app)}>{t("Remove")}</KagoMenuItem>
                  <KagoMenuSeparator />
                </>
              ) : null}
              <KagoMenuItem icon={<Plus />} onClick={() => editExternalApp("new")}>{t("Add app…")}</KagoMenuItem>
            </>
          }
        >
          {/* A link, so that the browser's own ways of opening one (middle click, the address on hover) all work. */}
          <a
            href={appHref(app)}
            target="_blank"
            rel="noopener noreferrer"
            draggable={false}
            className={ICON_CLASS}
            // The whole name, for when there was no room for it.
            title={app.embed ? app.name : `${app.name} · ${t("Opens in a new tab")}`}
            onClick={(event) => {
              // One that is shown inside Kago opens there on a plain click; a click with a key held is still the browser's to take.
              if (!app.embed || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              openExternalApp(app);
            }}
          >
            <DesktopIconBody icon={<ExternalAppIcon name={app.name} icon={app.icon} leaves={!app.embed} className="size-full" />} label={app.name} />
          </a>
        </KagoContextMenu>
      ))}
      {home ? null : (
        <div data-empty="" className="kago-card mt-2 flex w-56 flex-col gap-2 max-sm:col-span-4 max-sm:w-auto rounded-lg border border-line bg-surface p-3 text-xs text-muted">
          {isAdmin ? (
            <>
              <p className="m-0">{t("There are no folders yet. Add a location to start browsing files.")}</p>
              <Button variant="default" onClick={() => store().openApp("settings", "locations")}>{t("Open Locations")}</Button>
            </>
          ) : (
            <p className="m-0">{t("No locations available. Contact an administrator")}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** What each tile holds, on a 24px field. Nothing here has a colour: the tile paints it. */
const GLYPHS = {
  files: (
    <KagoAppIcon>
      <path d="M2.5 6.7a2.2 2.2 0 0 1 2.2-2.2h3.8a2.2 2.2 0 0 1 1.8 1l.8 1.2a2.2 2.2 0 0 0 1.8 1h6.4a2.2 2.2 0 0 1 2.2 2.2v7.4a2.2 2.2 0 0 1-2.2 2.2H4.7a2.2 2.2 0 0 1-2.2-2.2z" fillOpacity={0.62} />
      <path d="M2.5 11.9a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v5.4a2.2 2.2 0 0 1-2.2 2.2H4.7a2.2 2.2 0 0 1-2.2-2.2z" />
    </KagoAppIcon>
  ),
  shares: (
    <KagoAppIcon>
      <path d="M17 6 7 12l10 6" fill="none" strokeWidth={2.2} />
      <circle cx="17.4" cy="5.8" r="3" />
      <circle cx="6.6" cy="12" r="3" />
      <circle cx="17.4" cy="18.2" r="3" />
    </KagoAppIcon>
  ),
  trash: (
    <KagoAppIcon>
      <path d="M9.2 5v-.7a1.5 1.5 0 0 1 1.5-1.5h2.6a1.5 1.5 0 0 1 1.5 1.5V5h3.7a1.1 1.1 0 0 1 0 2.2h-13a1.1 1.1 0 0 1 0-2.2zm1.5 0h2.6v-.5a.3.3 0 0 0-.3-.3h-2a.3.3 0 0 0-.3.3z" fillRule="evenodd" />
      <path d="M6.3 8.7h11.4l-.8 10.3a2.2 2.2 0 0 1-2.2 2H9.3a2.2 2.2 0 0 1-2.2-2zm3.3 2.3a.7.7 0 0 0-.7.75l.4 6a.7.7 0 0 0 1.4-.1l-.4-6a.7.7 0 0 0-.7-.65zm4.8 0a.7.7 0 0 0-.7.65l-.4 6a.7.7 0 0 0 1.4.1l.4-6a.7.7 0 0 0-.7-.75z" fillRule="evenodd" />
    </KagoAppIcon>
  )
};

const ICON_CLASS = "kago-desktop-icon kago-flat group flex w-28 flex-col max-sm:w-full max-sm:min-w-0 items-center gap-1.5 rounded-lg px-1 py-2 text-inherit no-underline outline-none focus-ring";

function DesktopIcon({ icon, label, tone, ...props }: React.ComponentProps<"button"> & { icon: ReactNode; label: string; /** The colour of the tile. */ tone: string }) {
  return (
    <button type="button" className={ICON_CLASS} {...props}>
      <DesktopIconBody icon={icon} label={label} tone={tone} />
    </button>
  );
}

/** What every desktop icon is made of, whether it is a button of Kago's or a link out of it. */
function DesktopIconBody({ icon, label, tone }: { icon: ReactNode; label: string; tone?: string }) {
  return (
    <>
      <span className="flex size-12 transition-transform group-active:scale-95" style={{ color: tone }}>{icon}</span>
      {/*
        One line, cut short when it is longer than the icon's place is wide: a name on two lines makes its icon taller
        than the ones beside it, and the rows stop lining up. The room above and below is for the shadow, which is
        cut off where the line is. Over a picture the name has to carry its own contrast.
      */}
      <span className="-my-1 w-full truncate py-1 text-center leading-tight group-data-[wallpaper]/canvas:text-white group-data-[wallpaper]/canvas:[text-shadow:0_0_2px_rgb(0_0_0/0.55),0_1px_3px_rgb(0_0_0/0.6),0_1px_10px_rgb(0_0_0/0.45)]">{label}</span>
    </>
  );
}
