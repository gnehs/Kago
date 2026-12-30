import { create } from "zustand";
import { fileViews } from "./fileLayout";

/** A name being typed over in the list a window shows, where the item is. `saving` once it has been given and is being written. */
type Renaming = { id: number; windowId: string; path: string; value: string; /** What has been typed so far, for a field drawn anew. */ draft?: string; selectEnd?: number; saving: boolean; resolve: (name: string | null) => void };

export const useRenameStore = create<{ current: Renaming | null }>(() => ({ current: null }));
let nextId = 0;

/** Whether the window lists the item, so that its name can be typed over where it stands. */
export const canRenameInline = (windowId: string | null, path: string) => Boolean(windowId && fileViews.get(windowId)?.items.some((item) => item.path === path));

/** Turns the item's name into a field and resolves to what was typed, or to nothing when it was left as it was. */
export function askNameInline(windowId: string, path: string, value: string, selectEnd?: number) {
  const view = fileViews.get(windowId);
  view?.reveal(view.items.findIndex((item) => item.path === path));
  return new Promise<string | null>((resolve) => {
    useRenameStore.getState().current?.resolve(null);
    useRenameStore.setState({ current: { id: ++nextId, windowId, path, value, selectEnd, saving: false, resolve } });
  });
}

/** Answers the field. A new name stays on show until `endRename`, so the old one is not seen again while it is written. */
export function settleRename(id: number, name: string | null) {
  const { current } = useRenameStore.getState();
  if (current?.id !== id || current.saving) return;
  useRenameStore.setState({ current: name === null ? null : { ...current, value: name, saving: true } });
  current.resolve(name);
}

export function keepDraft(id: number, draft: string) {
  useRenameStore.setState(({ current }) => ({ current: current?.id === id ? { ...current, draft } : current }));
}

export function endRename(path: string) {
  if (useRenameStore.getState().current?.path === path) useRenameStore.setState({ current: null });
}
