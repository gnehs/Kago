import { useEffect, useState } from "react";
import { useRoots } from "@/api/hooks";
import { DestinationDialog, type FolderRef } from "@/components/kago/folder-picker";
import { createPrompt } from "@/stores/prompt";
import { useRecentStore } from "@/stores/recent";
import { useSettingsStore } from "@/stores/settings";

const destination = createPrompt<{ window: string | null; title: string; confirmLabel: string; /** Where the things are now. */ from: FolderRef; /** They have to go somewhere else. */ leaves: boolean }, FolderRef>();
const useDestinationStore = destination.useStore;
const settle = destination.settle;

/** Asks which folder something is to go to. */
export const promptDestination = destination.ask;

/** How many folders are offered above the tree. */
const MAX_PLACES = 8;

export function DestinationPromptHost() {
  const pending = useDestinationStore((state) => state.request);
  // The last request stays on show while its dialog fades out.
  const [request, setRequest] = useState(pending);
  useEffect(() => {
    if (pending) setRequest(pending);
  }, [pending]);
  const roots = useRoots().data ?? [];
  const favorites = useSettingsStore((state) => state.favorites);
  const recent = useRecentStore((state) => state.folders);
  if (!request) return null;

  const { from } = request;
  const writable = new Set(roots.filter((root) => !root.readonly).map((root) => root.slug));
  const places = [...new Map([...favorites, ...recent].map((folder) => [`${folder.rootSlug}:${folder.path}`, folder])).values()]
    .filter((folder) => writable.has(folder.rootSlug) && !(folder.rootSlug === from.rootSlug && folder.path === from.path))
    .slice(0, MAX_PLACES);

  return (
    <DestinationDialog
      open={Boolean(pending)}
      scope={request.window}
      onClose={() => settle(null)}
      onGone={() => setRequest(null)}
      title={request.title}
      confirmLabel={request.confirmLabel}
      roots={roots}
      start={from}
      staying={request.leaves ? from : undefined}
      places={places}
      onChoose={settle}
    />
  );
}
