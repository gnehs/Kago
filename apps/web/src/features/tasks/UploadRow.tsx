import { Ban, Check, Laptop, Upload as UploadGlyph } from "lucide-react";
import { confirmAction } from "@/stores/dialogs";
import { Button } from "@/components/ui/button";
import { formatDuration, formatSize, formatWholeSize } from "@/lib/format";
import type { Upload } from "@/stores/uploads";
import { AttentionCard, LineCard, ProgressCard, StopButton, WorkTitle } from "./TaskRow";
import { t } from "@/lib/i18n";

/** An upload as a sentence, worded as a task is: what goes, and where to. */
export function uploadSentence(upload: Upload) {
  const first = upload.items[0];
  const more = upload.items.length - 1;
  return { verb: t("Upload"), subject: first ? (more > 0 ? t("{name} and {count} more", { name: first.name, count: more }) : first.name) : null, destination: upload.destination.name || null };
}

/** How long the rest of an upload will take, once that can be told. */
export const uploadLeft = (upload: Upload) => (upload.phase === "uploading" && upload.speed > 0 ? t("{duration} left", { duration: formatDuration((upload.total - upload.loaded) / upload.speed) }) : null);

/** Where a running upload is: the file going across, or what it waits on. */
export function uploadNow(upload: Upload) {
  if (upload.phase === "reading") return t("Reading… {count} item found | Reading… {count} items found", { count: upload.found });
  if (upload.phase === "processing") return t("Processing…");
  return upload.current ?? "";
}

/** An upload from this tab, in the shape a task in the same state has. */
export function UploadRow({ upload }: { upload: Upload }) {
  const title = <WorkTitle {...uploadSentence(upload)} />;
  // An upload that is sending is asked about first, as a running task is; one that has not started just stops.
  async function ask() {
    if ((upload.phase === "uploading" || upload.phase === "processing") && !(await confirmAction({ title: t("Stop this upload?"), description: t("Files that have gone across stay in the folder. The rest are not sent."), confirmLabel: t("Stop"), destructive: true }))) return;
    upload.cancel();
  }
  const stop = { label: t("Stop upload"), onClick: () => void ask() };

  if (upload.phase === "reading" || upload.phase === "uploading" || upload.phase === "processing") {
    const reading = upload.phase === "reading";
    const count = upload.files > 1 ? t("{done}/{total} items", { done: upload.done, total: upload.files }) : null;
    return (
      <ProgressCard
        title={title}
        value={reading ? undefined : upload.loaded}
        max={Math.max(upload.total, 1)}
        left={uploadNow(upload)}
        right={[count, uploadLeft(upload)].filter(Boolean).join(" · ") || null}
        cancel={stop}
        detail={
          reading ? null : (
            <>
              <div>{`${formatWholeSize(upload.loaded)} / ${formatWholeSize(upload.total)}`}</div>
              {upload.speed > 0 && upload.phase === "uploading" ? <div>{formatSize(upload.speed)}/s</div> : null}
            </>
          )
        }
      />
    );
  }

  if (upload.phase === "failed") {
    return (
      <AttentionCard
        title={title}
        label={t("Failed")}
        reason={upload.error}
        action={
          upload.retry ? (
            <Button size="sm" onClick={upload.retry.run}>
              {t("Retry the remaining {count} item | Retry the remaining {count} items", { count: upload.retry.remaining })}
            </Button>
          ) : null
        }
      />
    );
  }

  if (upload.phase === "queued") {
    return (
      <LineCard>
        <UploadGlyph className="size-3.5 shrink-0 text-faint" aria-hidden />
        {title}
        <span className="shrink-0 text-xs text-muted">{t("Queued")}</span>
        <StopButton {...stop} />
      </LineCard>
    );
  }

  return (
    <LineCard>
      {upload.phase === "done" ? <Check className="size-4 shrink-0 text-success" aria-label={t("Done")} /> : <Ban className="size-4 shrink-0 text-muted" aria-label={t("Cancelled")} />}
      {title}
    </LineCard>
  );
}

/** Said once over the uploads, not on each of them: only this page carries them. */
export function UploadsNote() {
  return (
    <p className="m-0 flex items-start gap-1.5 px-1 text-xs text-muted">
      <Laptop className="mt-px size-3.5 shrink-0" />
      {t("This computer is uploading. Keep this page open until it finishes.")}
    </p>
  );
}
