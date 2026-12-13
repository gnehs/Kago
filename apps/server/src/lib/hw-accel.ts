import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { DeviceChoice } from "@kago/contract";
import type { Db } from "../db/db.js";
import { logger } from "./logger.js";

const execFileAsync = promisify(execFile);

const RENDER_NODE_DIR = "/dev/dri";

export type { DeviceChoice } from "@kago/contract";

const SETTING_KEY = "transcode_device";
const deviceChoiceSchema = z.union([z.enum(["auto", "software", "nvenc", "videotoolbox"]), z.string().regex(/^vaapi:\/[^\x00-\x1f]{1,255}$/)]);

/** What was stored under the setting; anything that is not a choice this server knows is `auto`. */
export function parseDeviceChoice(stored: unknown): DeviceChoice {
  const parsed = z.object({ device: deviceChoiceSchema }).safeParse(stored);
  return parsed.success ? (parsed.data.device as DeviceChoice) : "auto";
}

export function readDeviceChoice(db: Db): DeviceChoice {
  const stored = db.prepare("SELECT value_json FROM app_settings WHERE key = ?").get(SETTING_KEY) as { value_json: string } | undefined;
  if (!stored) return "auto";
  try {
    return parseDeviceChoice(JSON.parse(stored.value_json));
  } catch {
    return "auto";
  }
}

export function writeDeviceChoice(db: Db, device: DeviceChoice): void {
  db.prepare("INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at").run(SETTING_KEY, JSON.stringify({ device }), new Date().toISOString());
}

export type DeviceCandidate = { kind: "nvenc" | "vaapi" | "videotoolbox"; node: string };

/**
 * The devices a choice allows, in the order to try them; none is the CPU. `auto` is what the environment says:
 * `TRANSCODE_HWACCEL` picks the kind of GPU, or `none` / `software` to do without, and `nodes` are the render nodes to try.
 */
export function candidatesFor(choice: DeviceChoice, nodes: string[], hwaccel: string): DeviceCandidate[] {
  if (choice === "software") return [];
  if (choice === "nvenc" || choice === "videotoolbox") return [{ kind: choice, node: "" }];
  if (choice !== "auto") return [{ kind: "vaapi", node: choice.slice("vaapi:".length) }];
  const wanted = hwaccel.toLowerCase();
  if (wanted === "none" || wanted === "software") return [];
  const all: DeviceCandidate[] = [{ kind: "nvenc", node: "" }, ...nodes.map((node): DeviceCandidate => ({ kind: "vaapi", node })), { kind: "videotoolbox", node: "" }];
  return all.filter((candidate) => wanted === "auto" || candidate.kind.startsWith(wanted));
}

export async function deviceCandidates(choice: DeviceChoice): Promise<DeviceCandidate[]> {
  return candidatesFor(choice, choice === "auto" ? await renderNodes() : [], process.env.TRANSCODE_HWACCEL ?? "auto");
}

/**
 * Looks for a device that works with `attempt`, which is given the candidates of the choice. A choice of one device
 * that turns out not to work falls back to automatic detection, so a GPU that is gone does not take playback with it.
 */
export async function detectDevice<T>(choice: DeviceChoice, attempt: (candidates: DeviceCandidate[]) => Promise<T | null>): Promise<T | null> {
  const found = await attempt(await deviceCandidates(choice));
  if (found || choice === "software") return found;
  if (choice === "auto") {
    const wanted = (process.env.TRANSCODE_HWACCEL ?? "auto").toLowerCase();
    if (wanted !== "auto" && wanted !== "none" && wanted !== "software") logger.warn(`TRANSCODE_HWACCEL=${wanted} is not usable here; falling back to software encoding`);
    return found;
  }
  logger.warn(`the transcoding device ${choice} is not usable here; detecting one automatically`);
  return attempt(await deviceCandidates("auto"));
}

/** The render nodes in /dev/dri as full paths, in the order the directory lists them. Throws as reading the directory does. */
export async function readRenderNodes(match: RegExp = /^renderD/): Promise<string[]> {
  return (await fsp.readdir(RENDER_NODE_DIR)).filter((name) => match.test(name)).map((name) => path.join(RENDER_NODE_DIR, name));
}

/** The render nodes to try, in order: the one `TRANSCODE_VAAPI_DEVICE` names, or else every one there is, none where the directory is not. */
export async function renderNodes(): Promise<string[]> {
  if (process.env.TRANSCODE_VAAPI_DEVICE) return [process.env.TRANSCODE_VAAPI_DEVICE];
  return (await readRenderNodes().catch(() => [] as string[])).sort();
}

/**
 * Runs a short encode of a test picture on a device, which throws if it cannot. `filter` is the whole `-vf` chain
 * and `encode` what takes the place of the software encoder.
 */
export async function testEncode(ffmpeg: string, input: string[], filter: string, encode: string[]): Promise<void> {
  await execFileAsync(
    ffmpeg,
    ["-nostdin", "-hide_banner", "-loglevel", "error", ...input, "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-frames:v", "30", "-vf", filter, ...encode, "-f", "null", "-"],
    { timeout: 20_000 }
  );
}
