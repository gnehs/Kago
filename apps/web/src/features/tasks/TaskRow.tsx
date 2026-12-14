import type { ReactNode } from "react";
import { confirmAction } from "@/stores/dialogs";
import { useQueryClient } from "@tanstack/react-query";
import { keys } from "@/api/keys";
import { Ban, Check, CircleAlert, Pause, Play, Square } from "lucide-react";
import { api, downloadUrl } from "@/api/client";
import { useRoots } from "@/api/hooks";
import { KagoIconButton } from "@/components/kago/icon-button";
import { KagoTooltip } from "@/components/kago/tooltip";
import { Button } from "@/components/ui/button";
import { extractWithPassword, lockedExtract } from "@/features/files/ArchivePassword";
import { formatPercent, formatSize } from "@/lib/format";
import { triggerDownload } from "@/lib/paths";
import { run } from "@/lib/run";
import { taskCurrentName } from "@/lib/taskLayout";
import type { FileTask } from "@/types/kago";
import { canCancelTask, canRetryTask, compressDownloadTarget, isCountingTask, taskErrorLabel, taskLeftLabel, taskProgressLabel, taskProgressMax, taskProgressValue, taskSentence, taskSpeedLabel, taskStatus } from "./taskUtils";
import { t } from "@/lib/i18n";

/**
 * What a piece of work is doing as a sentence: the verb stays whole, the subject gives way first, the destination
 * after it. Neither is cut down to a stub of dots: the subject keeps a few letters, and the destination, where
 * there is no room for a word of it, is left out.
 */
export function WorkTitle({ verb, subject, destination }: { verb: string; subject: string | null; destination: string | null }) {
  return (
    <span className="@container/title flex min-w-0 flex-1" title={[verb, subject, destination && `→ ${destination}`].filter(Boolean).join(" ")}>
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
        <span className="shrink-0 font-medium">{verb}</span>
        {subject ? <span className="min-w-14 shrink-[3] truncate">{subject}</span> : null}
        {destination ? <span className="min-w-14 shrink truncate text-muted @max-[10rem]/title:hidden">→ {destination}</span> : null}
      </span>
    </span>
  );
}

function TaskTitle({ task }: { task: FileTask }) {
  const roots = useRoots().data;
  return <WorkTitle {...taskSentence(task, (slug) => roots?.find((root) => root.slug === slug)?.name)} />;
}

/** Stopping work is not closing a card, so it does not wear the X a notification is closed with. */
export function StopButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <KagoIconButton label={label} size="sm" onClick={onClick}>
      <Square className="size-3! fill-current" />
    </KagoIconButton>
  );
}

/** A thin line of a card, for work that waits or is over: it has a border and no shadow, so what is under way stands out. */
export function LineCard({ children }: { children: ReactNode }) {
  return <div className="kago-card flex h-8 shrink-0 items-center gap-2 rounded-md border border-line pr-1.5 pl-2 text-ink shadow-none">{children}</div>;
}

/** Work that wants a look: what it is, why it stopped, and what would get it going again. A narrow card puts the reason on a line of its own. */
export function AttentionCard({ title, label, reason, action }: { title: ReactNode; label: string; reason: string; action: ReactNode }) {
  return (
    <div className="kago-card @container shrink-0 rounded-md border border-line text-ink">
      <div className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5 pr-1.5 pl-3">
        <CircleAlert className="size-4 shrink-0 text-danger" aria-label={label} />
        {title}
        <span className="min-w-0 shrink truncate text-xs text-danger @max-sm:order-last @max-sm:basis-full @max-sm:pl-6" title={reason}>
          {reason}
        </span>
        {action}
      </div>
    </div>
  );
}

/**
 * A card for work in progress: the title and how far along it is, a bar, and under it what is being worked on and
 * how long is left. The detail that does not fit in a line is in the tooltip. The bar runs to and fro without a value.
 */
export function ProgressCard({ title, value, max, left, right, cancel, detail }: { title: ReactNode; value: number | undefined; max: number; left: ReactNode; right: string | null; cancel: { label: string; onClick: () => void } | null; detail: ReactNode }) {
  const percent = value === undefined ? null : formatPercent(value, max);
  return (
    <KagoTooltip label={detail}>
      <div className="kago-card flex min-h-[62px] shrink-0 items-center gap-2 rounded-md border border-line py-2 pr-1.5 pl-3 text-ink">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-baseline gap-2">
            {title}
            {percent ? <span className="shrink-0 font-semibold text-accent tabular-nums">{percent}%</span> : null}
          </div>
          <progress className="h-1" value={value} max={max} />
          <div className="flex items-start gap-2 text-xs text-muted">
            <span className="min-w-0 flex-1 truncate">{left}</span>
            {right ? <span className="shrink-0 tabular-nums">{right}</span> : null}
          </div>
        </div>
        {cancel ? <StopButton {...cancel} /> : null}
      </div>
    </KagoTooltip>
  );
}

/**
 * A task as a card, in the shape its state gives it: work under way is tall, with a bar; one that needs the
 * user is a line with what to do about it; the ones waiting, paused or done are thin lines. `position` is a
 * queued task's place in the queue.
 */
export function TaskRow({ task, position }: { task: FileTask; position?: number }) {
  const queryClient = useQueryClient();

  async function act(verb: "cancel" | "pause" | "resume" | "retry") {
    await run(async () => {
      await api(`/api/tasks/${task.id}/${verb}`, { method: "POST" });
      await queryClient.invalidateQueries({ queryKey: keys.tasks() });
    });
  }
  // Stopping work under way cannot be taken back, so it is asked first; one still waiting its turn just leaves the queue.
  async function stop() {
    if (task.status === "running" && !(await confirmAction({ title: t("Stop this task?"), description: t("What it has done so far stays as it is. The rest is not done."), confirmLabel: t("Stop"), destructive: true }))) return;
    await act("cancel");
  }
  const cancel = canCancelTask(task) ? { label: t("Stop"), onClick: () => void stop() } : null;

  if (task.status === "running" || task.status === "cancelling") {
    const speed = taskSpeedLabel(task);
    const counting = isCountingTask(task);
    return (
      <ProgressCard
        title={<TaskTitle task={task} />}
        value={counting ? undefined : taskProgressValue(task)}
        max={taskProgressMax(task)}
        left={task.status === "cancelling" ? taskStatus(task).label : taskCurrentName(task) ?? (counting ? taskProgressLabel(task) : null)}
        right={taskLeftLabel(task)}
        cancel={cancel}
        detail={
          <>
            <div>{taskProgressLabel(task)}</div>
            {speed ? <div>{speed}</div> : null}
          </>
        }
      />
    );
  }

  if (task.status === "failed" || task.status === "interrupted") {
    const locked = lockedExtract(task);
    return (
      <AttentionCard
        title={<TaskTitle task={task} />}
        label={taskStatus(task).label}
        reason={task.error_message ? taskErrorLabel(task.error_message) : taskStatus(task).label}
        action={
          locked ? (
            <Button size="sm" onClick={() => void extractWithPassword(queryClient, locked, task.error_message ?? "")}>
              {t("Enter password")}
            </Button>
          ) : canRetryTask(task) ? (
            <Button size="sm" onClick={() => void act("retry")}>
              {t("Retry")}
            </Button>
          ) : null
        }
      />
    );
  }

  if (task.status === "queued" || task.status === "paused") {
    const paused = task.status === "paused";
    return (
      <LineCard>
        <span className="flex w-4 shrink-0 justify-end text-[11px] text-faint tabular-nums">{paused ? <Pause className="size-3.5" aria-label={taskStatus(task).label} /> : position}</span>
        <TaskTitle task={task} />
        {paused ? <span className="shrink-0 text-xs text-muted">{taskStatus(task).label}</span> : task.total_bytes > 0 ? <span className="shrink-0 text-xs text-faint tabular-nums">{formatSize(task.total_bytes)}</span> : null}
        <KagoIconButton label={paused ? t("Resume") : t("Pause")} size="sm" onClick={() => void act(paused ? "resume" : "pause")}>
          {paused ? <Play /> : <Pause />}
        </KagoIconButton>
        {cancel ? <StopButton {...cancel} /> : null}
      </LineCard>
    );
  }

  const download = compressDownloadTarget(task);
  const downloadHref = download ? downloadUrl(download.rootSlug, download.path) : null;
  return (
    <LineCard>
      {task.status === "done" ? <Check className="size-4 shrink-0 text-success" aria-label={taskStatus(task).label} /> : <Ban className="size-4 shrink-0 text-muted" aria-label={taskStatus(task).label} />}
      <TaskTitle task={task} />
      {downloadHref ? (
        <Button size="sm" onClick={() => triggerDownload(downloadHref)}>
          {t("Download")}
        </Button>
      ) : null}
      {canRetryTask(task) ? (
        <Button size="sm" onClick={() => void act("retry")}>
          {t("Retry")}
        </Button>
      ) : null}
    </LineCard>
  );
}
