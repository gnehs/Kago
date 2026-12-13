import { useEffect, useState } from "react";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import type { DeviceChoice, TranscodeDeviceState } from "@kago/contract";
import { api } from "@/api/client";
import { Card } from "@/components/kago/page";
import { Select } from "@/components/ui/input";
import { t } from "@/lib/i18n";

type Option = TranscodeDeviceState["options"][number];

function optionLabel(option: Option): string {
  const name = option.device === "auto" ? t("Automatic")
    : option.device === "software" ? t("CPU (software)")
    : option.device === "nvenc" ? t("NVIDIA NVENC")
    : option.device === "videotoolbox" ? t("Apple VideoToolbox")
    : t("Intel/AMD VAAPI ({node})", { node: option.label ?? option.device.slice("vaapi:".length) });
  return option.missing ? t("{device} (not found)", { device: name }) : name;
}

/** The kind of device a choice asks for, in the words the server reports what it uses in. */
function kindOf(device: DeviceChoice): string | null {
  return device === "auto" ? null : device.startsWith("vaapi:") ? "vaapi" : device;
}

function inUse(kind: string | null): string {
  return kind === "nvenc" ? t("NVIDIA NVENC") : kind === "vaapi" || kind === "vaapi-cqp" ? t("VAAPI") : kind === "videotoolbox" ? t("Apple VideoToolbox") : t("the CPU");
}

/** Which device video playback and conversions use, for an administrator to pick. Saving test-encodes on it, which takes a few seconds. */
export function TranscodeDeviceCard() {
  const [state, setState] = useState<TranscodeDeviceState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<TranscodeDeviceState>("/api/transcode/device", { signal: controller.signal })
      .then(setState)
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : t("Couldn’t load the transcoding device"));
      });
    return () => controller.abort();
  }, []);

  const choose = async (device: DeviceChoice) => {
    setSaving(true);
    setError(null);
    try {
      setState(await api<TranscodeDeviceState>("/api/transcode/device", { method: "PUT", body: JSON.stringify({ device }), quiet: true }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Couldn’t change the transcoding device"));
    } finally {
      setSaving(false);
    }
  };

  const wanted = state ? kindOf(state.device) : null;
  const notUsed = state != null && wanted != null && (state.playback.replace("-cqp", "") !== wanted || (state.conversion ?? "software") !== wanted);

  return (
    <Card title={t("Transcoding device")} description={t("Used for playback and conversions.")}>
      <div className="flex flex-col gap-3">
        <Select aria-label={t("Transcoding device")} className="w-full max-w-80" disabled={state == null || saving} value={state?.device ?? "auto"} onChange={(event) => void choose(event.target.value as DeviceChoice)}>
          {(state?.options ?? [{ device: "auto" as const }]).map((option) => <option key={option.device} value={option.device}>{optionLabel(option)}</option>)}
        </Select>
        {saving ? (
          <p role="status" className="m-0 flex items-center gap-2 text-muted">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            {t("Testing the device…")}
          </p>
        ) : state ? (
          <p className="m-0 text-xs text-muted">{t("Playback uses {playback}. Conversions use {conversion}.", { playback: inUse(state.playback), conversion: inUse(state.conversion) })}</p>
        ) : null}
        {!saving && notUsed ? (
          <p className="m-0 flex items-start gap-2 text-warning">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {t("The chosen device didn’t work, so the server detects one automatically.")}
          </p>
        ) : null}
        {error ? <p role="alert" className="m-0 text-danger">{error}</p> : null}
      </div>
    </Card>
  );
}
