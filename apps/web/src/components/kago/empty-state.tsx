import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

export function KagoEmptyState({ icon, title, description, className, children }: { icon?: ReactNode; title: string; description?: string; className?: string; children?: ReactNode }) {
  return (
    <div data-empty="" className={cn("flex flex-col items-center justify-center gap-1.5 px-6 py-10 text-center text-muted", className)}>
      {icon ? <span className="mb-2 flex size-14 items-center justify-center rounded-full bg-idle text-muted [&>.lucide]:size-6">{icon}</span> : null}
      <strong className="text-sm font-semibold text-ink">{title}</strong>
      {description ? <span className="max-w-xs">{description}</span> : null}
      {children ? <div className="mt-2 flex flex-wrap justify-center gap-2">{children}</div> : null}
    </div>
  );
}

export function KagoSpinner({ className }: { className?: string }) {
  return <Loader2 className={cn("animate-spin text-muted", className)} aria-label={t("Loading")} />;
}

export function KagoLoading() {
  return (
    <div className="kago-wait flex items-center justify-center p-10">
      <KagoSpinner className="size-5" />
    </div>
  );
}
