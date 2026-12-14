import { useEffect } from "react";
import { formatSize } from "@/lib/format";
import { dismissToast, hasToast, toast } from "@/stores/toast";
import { isUploadActive, useUploadStore, type Upload, type UploadPhase } from "@/stores/uploads";
import { workLine } from "./taskToast";
import { uploadLeft, uploadNow, uploadSentence } from "./UploadRow";
import { t } from "@/lib/i18n";

const keyOf = (id: number) => `upload:${id}`;

/** The uploads whose notification is up, and the phase each was last seen in. */
const followed = new Set<number>();
const seen = new Map<number, UploadPhase>();

function show(upload: Upload) {
  const { verb, subject, destination } = uploadSentence(upload);
  const line = workLine(verb, subject, destination);
  const key = keyOf(upload.id);
  if (upload.phase === "queued") {
    toast(`${line} · ${t("Queued")}`, "info", { key, ongoing: true, work: "waiting" });
    return;
  }
  const reading = upload.phase === "reading";
  const count = upload.files > 1 ? t("{done}/{total} items", { done: upload.done, total: upload.files }) : null;
  toast(line, "info", {
    key,
    ongoing: true,
    work: "running",
    progress: {
      value: upload.loaded,
      max: Math.max(upload.total, 1),
      detail: [uploadNow(upload), count, uploadLeft(upload)].filter(Boolean).join(" · "),
      speed: upload.phase === "uploading" && upload.speed > 0 ? `${formatSize(upload.speed)}/s` : undefined,
      unknown: reading
    }
  });
}

/** How an upload ended, said in the place of its count. */
function settle(upload: Upload) {
  const key = keyOf(upload.id);
  const folder = upload.destination.name;
  if (upload.phase === "done") {
    toast(
      upload.files > 0
        ? t("Uploaded {count} file to “{folder}” | Uploaded {count} files to “{folder}”", { count: upload.files, folder })
        : t("Created {count} folder in “{folder}” | Created {count} folders in “{folder}”", { count: upload.folders, folder }),
      "info",
      { key }
    );
  } else if (upload.phase === "cancelled") toast(t("Upload cancelled"), "info", { key });
  else if (upload.phase === "failed") {
    // A large upload runs long enough for no one to be watching when it fails, so what went wrong waits to be read.
    const retry = upload.retry;
    toast(upload.error, "error", { key, ongoing: true, action: retry ? { label: t("Retry the remaining {count} item | Retry the remaining {count} items", { count: retry.remaining }), run: retry.run } : undefined });
  }
}

function report(uploads: Upload[]) {
  for (const upload of uploads) {
    const before = seen.get(upload.id);
    seen.set(upload.id, upload.phase);
    const was = before !== undefined && isUploadActive({ phase: before });
    if (isUploadActive(upload)) {
      // New, or sent again after it failed: it is followed from here.
      if (!was) followed.add(upload.id);
      // Put out of sight by hand: it is not put back up. How it ends is still said.
      else if (followed.has(upload.id) && !hasToast(keyOf(upload.id))) followed.delete(upload.id);
      if (followed.has(upload.id)) show(upload);
    } else if (was) {
      followed.delete(upload.id);
      settle(upload);
    }
  }
  for (const id of seen.keys()) {
    if (uploads.some((upload) => upload.id === id)) continue;
    // Taken off without a trace: nothing came of it, so nothing is said.
    if (followed.delete(id)) dismissToast(keyOf(id));
    seen.delete(id);
  }
}

/** Keeps a notification for each upload of this tab counting along with it, and then says how it ended. */
export function useUploadToasts() {
  useEffect(() => useUploadStore.subscribe((state) => report(state.uploads)), []);
}
