import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { DeviceChoice, TranscodeDeviceState } from "@kago/contract";
import type { Db } from "../db/db.js";
import { AppError } from "../lib/errors.js";
import { parseDeviceChoice, readDeviceChoice, readRenderNodes, writeDeviceChoice } from "../lib/hw-accel.js";
import type { ConvertService } from "./convert.service.js";
import type { MediaService } from "./media.service.js";

const execFileAsync = promisify(execFile);

export const transcodeDeviceSchema = z.object({ device: z.string().min(1).max(300) }).strict();

/** Which device playback and conversions run on, as the administrator chose it. */
export class TranscodeDeviceService {
  private readonly ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
  private nvidia: Promise<boolean> | null = null;

  constructor(
    private readonly db: Db,
    private readonly media: MediaService,
    private readonly convert: ConvertService
  ) {}

  /** Whether this ffmpeg has an NVENC encoder. It says nothing of a card being there; that is for the test encode to find out. */
  private hasNvenc(): Promise<boolean> {
    this.nvidia ??= execFileAsync(this.ffmpeg, ["-hide_banner", "-encoders"], { timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }).then(
      ({ stdout }) => /\b(h264|hevc)_nvenc\b/.test(stdout),
      () => false
    );
    return this.nvidia;
  }

  private async options(chosen: DeviceChoice): Promise<TranscodeDeviceState["options"]> {
    const options: TranscodeDeviceState["options"] = [{ device: "auto" }, { device: "software" }];
    if (await this.hasNvenc()) options.push({ device: "nvenc" });
    if (process.platform === "linux") {
      const nodes = new Set(await readRenderNodes().catch(() => [] as string[]));
      if (process.env.TRANSCODE_VAAPI_DEVICE) nodes.add(process.env.TRANSCODE_VAAPI_DEVICE);
      for (const node of [...nodes].sort()) options.push({ device: `vaapi:${node}`, label: node });
    }
    if (process.platform === "darwin") options.push({ device: "videotoolbox" });
    if (!options.some((option) => option.device === chosen)) options.push({ device: chosen, ...(chosen.startsWith("vaapi:") ? { label: chosen.slice("vaapi:".length) } : {}), missing: true });
    return options;
  }

  async state(): Promise<TranscodeDeviceState> {
    const device = readDeviceChoice(this.db);
    const [options, support] = await Promise.all([this.options(device), this.convert.support()]);
    return { device, options, playback: this.media.encoder, conversion: support.hardware?.device ?? null };
  }

  /** Saves the choice and looks for the encoder again with it, which test-encodes on the device and takes a few seconds. */
  async set(input: unknown): Promise<{ state: TranscodeDeviceState; device: DeviceChoice }> {
    const { device } = transcodeDeviceSchema.parse(input);
    const choice = parseDeviceChoice({ device });
    const options = await this.options(readDeviceChoice(this.db));
    if (choice.toString() !== device || !options.some((option) => option.device === choice && !option.missing)) throw new AppError(400, "This device is not available", "INVALID_INPUT");
    writeDeviceChoice(this.db, choice);
    await Promise.all([this.media.redetect(), this.convert.support()]);
    return { state: await this.state(), device: choice };
  }
}
