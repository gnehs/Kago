import { CircleAlert, Minus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPercent } from "@/lib/format";
import { useToastStore, type Toast } from "@/stores/toast";
import { t } from "@/lib/i18n";

/** The shape of a notification that counts: a card with a bar in it, where one that only says something is a pill. */
const card = "flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-1.5 py-2 pr-1.5 pl-3";

/** How far along a piece of work is, from 0 to 1; nothing while that cannot be told. */
const fraction = (toast: Toast) => (toast.progress && !toast.progress.unknown ? toast.progress.value / Math.max(toast.progress.max, 1) : null);

/**
 * Notifications at the foot of the screen. Two or more pieces of work under way are one card that counts them all,
 * rather than a card each piled over the windows; pressing it opens where they are listed (`onOpenWork`).
 */
export function KagoToaster({ onOpenWork }: { onOpenWork?: () => void }) {
  const { toasts, dismiss, hold, release } = useToastStore();
  const work = toasts.filter((toast) => toast.work && !toast.leaving);
  const together = work.length > 1;
  const shown = together ? toasts.filter((toast) => !work.includes(toast) || toast === work[0]) : toasts;
  // Said the way the task button says it, so the two never count the same work differently.
  const running = work.filter((toast) => toast.work === "running").length;
  const waiting = work.length - running;
  const count = [running > 0 ? t("{count} in progress", { count: running }) : null, waiting > 0 ? t("{count} waiting", { count: waiting }) : null].filter(Boolean).join(" · ");
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[1000] flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2" role="status" aria-live="polite">
      {shown.map((toast) =>
        together && toast === work[0] ? (
          <div key="work" className={cn("kago-toast pointer-events-auto kago-glass rounded-lg", card)} aria-live="off">
            <Count
              title={onOpenWork ? <button className="-mx-1 truncate rounded-sm px-1 text-left outline-none kago-flat focus-ring" onClick={onOpenWork}>{count}</button> : count}
              value={work.reduce((sum, entry) => sum + (fraction(entry) ?? 0), 0) / work.length}
              max={1}
              details={t("Total progress")}
              close={<Close icon={Minus} label={t("Hide notification")} onClick={() => work.forEach((entry) => dismiss(entry.id))} />}
            />
          </div>
        ) : (
        // One element whichever shape it has, so a count that turns into its outcome changes where it is and does not arrive again.
        <div
          key={toast.id}
          data-leaving={toast.leaving ? "" : undefined}
          className={cn("kago-toast pointer-events-auto kago-glass rounded-lg", toast.progress ? card : "flex max-w-full items-center gap-2 py-1.5 pr-1.5 pl-3 sm:max-w-md", toast.kind === "error" && "text-danger")}
          // A count changes too often to be read out each time; what it ends as is.
          aria-live={toast.progress ? "off" : undefined}
          // Still being read: it does not go while the pointer is on it.
          onPointerEnter={() => hold(toast.id)}
          onPointerLeave={() => release(toast.id)}
          onFocusCapture={() => hold(toast.id)}
          onBlurCapture={() => release(toast.id)}
        >
          {toast.progress ? (
            <Count title={toast.message} speed={toast.progress.speed} value={toast.progress.unknown ? null : toast.progress.value} max={toast.progress.max} details={toast.progress.detail} close={<Close icon={Minus} label={t("Hide notification")} onClick={() => dismiss(toast.id)} />} />
          ) : (
            <>
              {toast.kind === "error" ? <CircleAlert /> : null}
              <span className="min-w-0 wrap-anywhere">{toast.message}</span>
              {toast.action ? (
                <button
                  className="shrink-0 rounded-sm px-1.5 py-0.5 font-medium text-accent outline-none kago-flat focus-ring"
                  onClick={() => {
                    toast.action!.run();
                    dismiss(toast.id);
                  }}
                >
                  {toast.action.label}
                </button>
              ) : null}
              <Close label={t("Dismiss notification")} onClick={() => dismiss(toast.id)} />
            </>
          )}
        </div>
        )
      )}
    </div>
  );
}

/** A card that counts is only put out of sight: the work goes on, so it does not wear the X that would read as stopping it. */
function Close({ icon: Icon = X, label, onClick }: { icon?: typeof X; label: string; onClick: () => void }) {
  return (
    <button className="shrink-0 rounded-sm p-1 text-muted outline-none kago-flat focus-ring" aria-label={label} onClick={onClick}>
      <Icon className="size-3.5" />
    </button>
  );
}

/**
 * What a card that counts holds: what is being done, a bar, and under it the figures, ending in how far along it is where the bar ends.
 * How fast it goes sits across from its name, where there is room for it whatever the figures run to.
 */
function Count({ title, speed, value, max, details, close }: { title: React.ReactNode; speed?: string; value: number | null; max: number; details: string; close: React.ReactNode }) {
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {speed ? <span className="shrink-0 text-xs text-muted tabular-nums">{speed}</span> : null}
        {close}
      </div>
      <progress className="mr-1.5 w-auto" value={value ?? undefined} max={Math.max(max, 1)} />
      <div className="mr-1.5 flex items-baseline gap-2 text-xs text-muted tabular-nums">
        <span className="min-w-0 flex-1 truncate">{details}</span>
        {value === null ? null : <span className="shrink-0">{formatPercent(value, max)}%</span>}
      </div>
    </>
  );
}
