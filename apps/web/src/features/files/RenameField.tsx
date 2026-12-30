import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { keepDraft, settleRename, useRenameStore } from "./inlineRename";

/** The path of the item whose name is being typed over in this window. */
export const useRenamingPath = (windowId: string) => useRenameStore((state) => (state.current?.windowId === windowId ? state.current.path : null));

/** The name of an item as a field, in the place of the name. Enter or a click elsewhere gives the new name; Escape leaves the old one. */
export function RenameField({ className }: { className?: string }) {
  const current = useRenameStore((state) => state.current);
  return current ? <Field key={current.id} id={current.id} initial={current.value} draft={current.draft} selectEnd={current.selectEnd} saving={current.saving} className={className} /> : null;
}

function Field({ id, initial, draft, selectEnd, saving, className }: { id: number; initial: string; draft?: string; selectEnd?: number; saving: boolean; className?: string }) {
  const [value, setValue] = useState(draft ?? initial);
  const input = useRef<HTMLInputElement>(null);
  const pressedOutside = useRef(false);

  useEffect(() => {
    const node = input.current!;
    node.focus({ preventScroll: true });
    node.setSelectionRange(0, selectEnd ?? node.value.length);
    const onPointerDown = (event: PointerEvent) => {
      if (event.target !== node) pressedOutside.current = true;
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      // Scrolled out of the list or navigated away from, there is no field left to answer. When the folder is only shown
      // another way, the field is there again in the new view.
      setTimeout(() => !document.querySelector(`[data-rename="${id}"]`) && settleRename(id, null));
    };
  }, [id, selectEnd]);

  const give = () => settleRename(id, value.trim() || null);
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();

  return (
    <input
      ref={input}
      data-rename={id}
      aria-label={t("Rename")}
      className={cn("kago-rename min-w-0 rounded-sm px-1 outline-none", className)}
      value={value}
      readOnly={saving}
      spellCheck={false}
      autoComplete="off"
      enterKeyHint="done"
      onChange={(event) => {
        setValue(event.target.value);
        keepDraft(id, event.target.value);
      }}
      onBlur={(event) => {
        // The browser itself lost the focus: the field is as it was when it comes back.
        if (!document.hasFocus()) return;
        // Nobody clicked away: the menu it was asked for from handed the focus back to its button as it closed. Only
        // something else to type into, such as quick open, may take it.
        const taker = event.relatedTarget;
        if (!pressedOutside.current && !taker?.closest("input, textarea, [contenteditable], [role=dialog]")) return void requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
        // Clicking away from a name that was not touched is not an answer.
        if (value === initial) settleRename(id, null);
        else give();
      }}
      onKeyDown={(event) => {
        // Enter that picks a word from an input method is not the end of the name.
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          give();
        } else if (event.key === "Escape") {
          event.preventDefault();
          settleRename(id, null);
        }
      }}
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
    />
  );
}
