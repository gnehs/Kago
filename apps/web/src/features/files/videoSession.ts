import { api } from "@/api/client";
import { getVideoHdr, getVideoHdrLift } from "@/lib/prefs";
import type { MediaInfo } from "@/types/kago";
import { INITIAL_RECOVERY } from "./playbackRecovery";
import { isHdrScreen, playsOriginal, videoOutput } from "./videoOutput";

type Session = { id: string; playlistUrl: string };
type SessionRequest = {
  rootSlug: string;
  path: string;
  mtime: number | undefined;
  height: number;
  audioIndex: number;
  subtitleIndex: number | null;
  subtitlePath: string | null;
  hdr: boolean;
  lift: boolean;
};

/** How long a stream made ready for a video that was only selected waits for it to be opened. */
const READY_MS = 45_000;

/** The one stream made ready ahead of its video being opened; its session is null when the server had no room for it. */
let ahead: { key: string; session: Promise<Session | null>; timer: ReturnType<typeof setTimeout> } | null = null;

const post = <T>(request: SessionRequest, more: { start: number; ahead?: boolean }) =>
  // The player says it is preparing for as long as this takes.
  api<T>("/api/media/sessions", { method: "POST", body: JSON.stringify({ ...request, ...more }), quiet: true });

export function closeSession(id: string) {
  void api(`/api/media/sessions/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true, quiet: true }).catch(() => {});
}

function dropAhead() {
  if (!ahead) return;
  globalThis.clearTimeout(ahead.timer);
  void ahead.session.then((session) => session && closeSession(session.id));
  ahead = null;
}

/** A stream of a video, beginning at `start` seconds: the one made ready for it when there is one. */
export async function openSession(request: SessionRequest, start: number): Promise<Session> {
  if (ahead?.key === JSON.stringify(request)) {
    const { session, timer } = ahead;
    globalThis.clearTimeout(timer);
    ahead = null;
    const ready = await session;
    if (ready) return ready;
  } else dropAhead();
  return post<Session>(request, { start });
}

/** Has the server begin the stream a selected video will need, should it be opened. Nothing is done for one the browser plays as it is. */
export function prepareSession(rootSlug: string, path: string, mtime: number | undefined, media: MediaInfo) {
  const { height, hdr, lift } = videoOutput(media, playsOriginal(media), {
    recovery: INITIAL_RECOVERY,
    picked: null,
    audioIndex: 0,
    burned: false,
    hdrScreen: isHdrScreen() && getVideoHdr(),
    liftWanted: getVideoHdrLift()
  });
  if (height === null) return dropAhead();
  const request: SessionRequest = { rootSlug, path, mtime, height, audioIndex: 0, subtitleIndex: null, subtitlePath: null, hdr, lift };
  const key = JSON.stringify(request);
  if (ahead?.key === key) return;
  dropAhead();
  void import("hls.js").catch(() => undefined);
  ahead = { key, session: post<Session | null>(request, { start: 0, ahead: true }).then((session) => session ?? null, () => null), timer: globalThis.setTimeout(dropAhead, READY_MS) };
}
