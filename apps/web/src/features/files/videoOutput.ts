import { getVideoQuality, type VideoQualityPref } from "@/lib/prefs";
import type { MediaInfo } from "@/types/kago";
import type { PlaybackRecovery } from "./playbackRecovery";
import { canDirectPlay, canPlayHdrStream } from "./videoCapabilities";

export const HDR_SCREEN = "(dynamic-range: high)";
export const isHdrScreen = () => globalThis.matchMedia?.(HDR_SCREEN).matches ?? false;

/** What was chosen for a video, or found out about playing it, that its own properties do not tell. */
type Choices = {
  recovery: PlaybackRecovery;
  picked: VideoQualityPref | null;
  audioIndex: number;
  /** Whether a subtitle is to be drawn into the picture. */
  burned: boolean;
  /** Whether the screen shows HDR and HDR is wanted on it. */
  hdrScreen: boolean;
  liftWanted: boolean;
};

/** How a video is sent: as the file it is when `height` is null, transcoded to that height otherwise. */
export type VideoOutput = { height: number | null; hdr: boolean; lift: boolean };

export const playsOriginal = (media: MediaInfo | undefined) => !media || !media.transcode || media.qualities.length === 0 || canDirectPlay(media);

/** `direct` is what `playsOriginal` says of the video. */
export function videoOutput(media: MediaInfo | undefined, direct: boolean, { recovery, picked, audioIndex, burned, hdrScreen, liftWanted }: Choices): VideoOutput {
  const qualities = media?.transcode ? media.qualities : [];
  const sourceHdr = media?.video?.hdr ?? null;
  // On a screen without HDR the server's tone mapping is used rather than whatever the browser makes of the file,
  // unless the original was asked for by hand in this window.
  const tonemapped = sourceHdr !== null && !hdrScreen && Boolean(media?.tonemap) && picked !== "direct";
  const directOk = qualities.length === 0 || (direct && !recovery.forceTranscode && audioIndex === 0 && !burned && !tonemapped);
  const height = resolveHeight(qualities, picked, directOk);
  // Only a transcode has the choice; the original file is whatever it is, and the browser maps it to the screen.
  const hdr = !recovery.forceSdr && height !== null && sourceHdr !== null && Boolean(media?.hdrOutput) && hdrScreen && canPlayHdrStream();
  // A browser shows HDR10 a stop darker than players that follow Apple's convention; the server makes up the difference.
  return { height, hdr, lift: hdr && sourceHdr === "pq" && liftWanted };
}

/** `null` plays the original file; a number is the height to transcode to. */
function resolveHeight(qualities: number[], picked: VideoQualityPref | null, directOk: boolean): number | null {
  if (qualities.length === 0) return null;
  const fallback = qualities.find((quality) => quality <= 1080) ?? qualities[qualities.length - 1]!;
  if (typeof picked === "number") return qualities.find((quality) => quality <= picked) ?? qualities[qualities.length - 1]!;
  if (picked === "direct") return directOk ? null : fallback;
  // No choice made in this window: follow the remembered one, but never upscale or re-encode a file that already fits it.
  const remembered = getVideoQuality();
  if (typeof remembered === "number" && remembered < qualities[0]!) return qualities.find((quality) => quality <= remembered) ?? qualities[qualities.length - 1]!;
  return directOk ? null : fallback;
}
