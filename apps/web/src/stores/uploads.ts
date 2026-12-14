import { create } from "zustand";
import { ApiError, serverMessage } from "@/api/client";
import { t } from "@/lib/i18n";

/**
 * Where an upload stands. It is read off the dropped folders (`reading`), waits behind the upload before it
 * (`queued`), sends its bytes (`uploading`), waits on the server for the last of them (`processing`), and ends
 * one of three ways. An ended upload stays on the list until it is cleared, as a finished task does.
 */
export type UploadState =
  | { phase: "reading"; found: number }
  | { phase: "queued" | "uploading" | "processing" }
  | { phase: "done" | "cancelled"; endedAt: number }
  | { phase: "failed"; endedAt: number; error: string; retry: { remaining: number; run: () => void } | null };

export type UploadPhase = UploadState["phase"];

/** Something at the top of what is uploaded: a file, or a folder with all that is in it. */
export type UploadItem = { name: string; kind: "file" | "folder"; loaded: number; total: number };

export type Upload = UploadState & {
  id: number;
  /** The folder it goes into, and what that folder is called. */
  destination: { rootSlug: string; path: string; name: string };
  items: UploadItem[];
  /** How many files it carries in all, and how many of them have gone across. */
  files: number;
  folders: number;
  done: number;
  loaded: number;
  total: number;
  /** Bytes per second over the last few seconds; 0 until there is enough data. */
  speed: number;
  /** The file going across now. */
  current: string | null;
  cancel: () => void;
};

export const UPLOAD_CANCELLED = "UPLOAD_CANCELLED";

/** Speed is averaged over this window so the remaining time does not jump around. */
const speedWindowMs = 4000;
const updateIntervalMs = 250;

let nextId = 1;

export const useUploadStore = create<{ uploads: Upload[] }>(() => ({ uploads: [] }));

/** Still to happen or happening: closing the tab would lose it. */
export const isUploadActive = (upload: { phase: UploadPhase }) => upload.phase === "reading" || upload.phase === "queued" || upload.phase === "uploading" || upload.phase === "processing";

/** Closing or reloading the tab drops every upload under way, so the browser asks first while there are any. */
const holdPage = (event: BeforeUnloadEvent) => event.preventDefault();
useUploadStore.subscribe((state, previous) => {
  const now = state.uploads.some(isUploadActive);
  const before = previous.uploads.some(isUploadActive);
  if (now && !before) window.addEventListener("beforeunload", holdPage);
  else if (!now && before) window.removeEventListener("beforeunload", holdPage);
});

/** Takes the ended uploads off the list, as clearing the finished tasks does. */
export const clearEndedUploads = () => useUploadStore.setState((state) => ({ uploads: state.uploads.filter(isUploadActive) }));

const patch = (id: number, changes: Partial<Upload> | ((upload: Upload) => Partial<Upload>)) =>
  useUploadStore.setState((state) => ({ uploads: state.uploads.map((upload) => (upload.id === id ? ({ ...upload, ...(typeof changes === "function" ? changes(upload) : changes) } as Upload) : upload)) }));

/** One upload runs at a time: two at once only share the line and both take longer. */
let line: Promise<void> = Promise.resolve();
function waitTurn(): Promise<() => void> {
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  const before = line;
  line = before.then(() => mine);
  return before.then(() => release);
}

/** A file of the plan, in the order the files are sent, and the top item it belongs to. */
export type PlannedFile = { name: string; size: number; item: number };

/** One upload as the person sees it, however many requests carry it. */
export type UploadJob = {
  readonly cancelled: boolean;
  /** How many items have been found so far while reading what was dropped. */
  found(count: number): void;
  /** What is to be sent, once it is known: the top items and the files in the order they go. */
  plan(plan: { items: Array<{ name: string; kind: "file" | "folder" }>; files: PlannedFile[]; folders: number }): void;
  /**
   * Waits its turn behind the uploads before it, then does the work. The work's requests report into the upload
   * one after another, and `sent` is how many of the plan's bytes went across before, to go on from there after a failure.
   */
  run(work: (send: <T>(path: string, form: FormData) => Promise<T>) => Promise<void>, sent: number): Promise<void>;
  finish(): void;
  fail(error: string, retry: { remaining: number; run: () => void } | null): void;
  /** Ends it as cancelled. */
  stop(): void;
  /** Nothing came of it: it is taken off the list without a trace. */
  discard(): void;
};

export function startUpload({ destination, items }: { destination: Upload["destination"]; items: Array<{ name: string; kind: "file" | "folder" }> }): UploadJob {
  const id = nextId++;
  let cancelled = false;
  let current: XMLHttpRequest | null = null;
  let files: PlannedFile[] = [];
  /** Where each planned file ends in the bytes of the whole upload. */
  let ends: number[] = [];

  const cancel = () => {
    cancelled = true;
    current?.abort();
    const upload = useUploadStore.getState().uploads.find((entry) => entry.id === id);
    // Nothing is in flight to say so when it is aborted, so it is said here.
    if (upload && (upload.phase === "reading" || upload.phase === "queued")) patch(id, { phase: "cancelled", endedAt: Date.now() });
  };
  useUploadStore.setState((state) => ({
    uploads: [...state.uploads, { id, phase: "reading", found: 0, destination, items: items.map((item) => ({ ...item, loaded: 0, total: 0 })), files: 0, folders: 0, done: 0, loaded: 0, total: 0, speed: 0, current: null, cancel }]
  }));

  /** How far each item and the whole have gone once `loaded` bytes are across. */
  function progress(loaded: number): Partial<Upload> {
    let done = 0;
    while (done < ends.length && ends[done]! <= loaded) done += 1;
    return { loaded, done, current: files[done]?.name ?? null };
  }
  function itemsAt(loaded: number, upload: Upload): UploadItem[] {
    const sent = upload.items.map(() => 0);
    let start = 0;
    for (const file of files) {
      sent[file.item]! += Math.max(0, Math.min(file.size, loaded - start));
      start += file.size;
    }
    return upload.items.map((item, index) => ({ ...item, loaded: sent[index]! }));
  }

  function sender(base: { bytes: number }) {
    const samples: Array<{ time: number; loaded: number }> = [{ time: performance.now(), loaded: base.bytes }];
    let lastUpdate = 0;
    return <T>(path: string, form: FormData) =>
      new Promise<T>((resolve, reject) => {
        if (cancelled) {
          reject(new ApiError(t("Upload cancelled"), UPLOAD_CANCELLED, 0));
          return;
        }
        let bytes = 0;
        for (const value of form.values()) if (value instanceof File) bytes += value.size;
        const xhr = new XMLHttpRequest();
        current = xhr;
        const fail = (error: ApiError) => {
          current = null;
          reject(error);
        };

        xhr.upload.onprogress = (event) => {
          const now = performance.now();
          // The request carries a little more than its files; what counts is the files' share of it.
          const sent = base.bytes + (event.lengthComputable && event.total > 0 ? Math.min(bytes, (event.loaded / event.total) * bytes) : Math.min(bytes, event.loaded));
          samples.push({ time: now, loaded: sent });
          while (samples.length > 2 && now - samples[0]!.time > speedWindowMs) samples.shift();
          const last = event.lengthComputable && event.loaded >= event.total;
          if (!last && now - lastUpdate < updateIntervalMs) return;
          lastUpdate = now;
          const first = samples[0]!;
          const elapsed = (now - first.time) / 1000;
          patch(id, (upload) => ({
            ...progress(sent),
            items: itemsAt(sent, upload),
            speed: elapsed > 0 ? (sent - first.loaded) / elapsed : 0,
            // The last bytes are across; what is left is the server writing them.
            phase: sent >= upload.total ? "processing" : "uploading"
          }));
        };
        xhr.onload = () => {
          let body: { error?: string; code?: string } | undefined;
          try {
            body = xhr.status === 204 ? undefined : JSON.parse(xhr.responseText);
          } catch {
            body = undefined;
          }
          if (xhr.status < 200 || xhr.status >= 300) {
            fail(new ApiError(serverMessage(body?.error ?? xhr.statusText), body?.code ?? "REQUEST_FAILED", xhr.status));
            return;
          }
          current = null;
          base.bytes += bytes;
          patch(id, (upload) => ({ ...progress(base.bytes), items: itemsAt(base.bytes, upload) }));
          resolve(body as T);
        };
        xhr.onerror = () => fail(new ApiError(t("The network connection was lost"), "NETWORK_ERROR", 0));
        xhr.onabort = () => fail(new ApiError(t("Upload cancelled"), UPLOAD_CANCELLED, 0));

        xhr.open("POST", path);
        xhr.withCredentials = true;
        xhr.setRequestHeader("x-kago-csrf", "1");
        xhr.send(form);
      });
  }

  const end = (state: UploadState) => patch(id, { ...state, speed: 0, current: null } as Partial<Upload>);

  return {
    get cancelled() {
      return cancelled;
    },
    found: (count) => patch(id, (upload) => (upload.phase === "reading" ? { found: count } : {})),
    plan(plan) {
      files = plan.files;
      let total = 0;
      ends = files.map((file) => (total += file.size));
      const sizes = plan.items.map(() => 0);
      for (const file of files) sizes[file.item]! += file.size;
      patch(id, { items: plan.items.map((item, index) => ({ ...item, loaded: 0, total: sizes[index]! })), files: files.length, folders: plan.folders, total });
    },
    async run(work, sent) {
      cancelled = false;
      patch(id, (upload) => ({ phase: "queued", cancel, ...progress(sent), items: itemsAt(sent, upload) }) as Partial<Upload>);
      const release = await waitTurn();
      try {
        if (cancelled) throw new ApiError(t("Upload cancelled"), UPLOAD_CANCELLED, 0);
        patch(id, (upload) => ({ phase: upload.total > 0 && sent >= upload.total ? "processing" : "uploading" }) as Partial<Upload>);
        await work(sender({ bytes: sent }));
      } finally {
        release();
      }
    },
    finish: () => end({ phase: "done", endedAt: Date.now() }),
    fail: (error, retry) => end({ phase: "failed", endedAt: Date.now(), error, retry }),
    stop: () => end({ phase: "cancelled", endedAt: Date.now() }),
    discard: () => useUploadStore.setState((state) => ({ uploads: state.uploads.filter((upload) => upload.id !== id) }))
  };
}

/** A single request as an upload of its own, for a page that shows only the upload under way. */
export async function uploadForm<T>(path: string, form: FormData, label: string): Promise<T> {
  const planned: PlannedFile[] = [];
  for (const value of form.values()) if (value instanceof File) planned.push({ name: value.name, size: value.size, item: 0 });
  const job = startUpload({ destination: { rootSlug: "", path: "", name: "" }, items: [{ name: label, kind: "file" }] });
  job.plan({ items: [{ name: label, kind: "file" }], files: planned, folders: 0 });
  try {
    let result: T | undefined;
    await job.run(async (send) => {
      result = await send<T>(path, form);
    }, 0);
    return result as T;
  } finally {
    job.discard();
  }
}

export const uploadLabel = (files: ArrayLike<File>) => (files.length === 1 ? files[0]!.name : t("{count} file | {count} files", { count: files.length }));

export const isUploadCancelled = (error: unknown) => error instanceof ApiError && error.code === UPLOAD_CANCELLED;
