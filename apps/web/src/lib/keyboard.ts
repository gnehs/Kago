/** A field the user types into, where a key is text and not a shortcut. */
function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Whether something else has the keyboard: an open dialog or menu, or a field being typed in. A shortcut then leaves the key alone. */
export const keyboardTaken = (event: KeyboardEvent) => Boolean(document.querySelector("[role=dialog], [role=menu]")) || isEditableTarget(event.target);
