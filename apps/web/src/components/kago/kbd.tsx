import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A key of the keyboard, drawn as the small plate a badge is, where a line of text says what the key does. */
export function KagoKbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn("kago-badge flex h-4.5 min-w-4.5 items-center justify-center rounded-[5px] px-1 font-sans text-[11px] text-muted", className)}>{children}</kbd>;
}
