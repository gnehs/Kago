import { useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, ListChecks } from "lucide-react";
import { useTasks } from "@/api/hooks";
import { KagoEmptyState, KagoLoading } from "@/components/kago/empty-state";
import { KagoIconButton } from "@/components/kago/icon-button";
import { KagoStatusBar } from "@/components/kago/status-bar";
import { Button } from "@/components/ui/button";
import { groupWork } from "@/lib/workModel";
import { isUploadActive, useUploadStore } from "@/stores/uploads";
import { UploadsNote } from "./UploadRow";
import { useClearFinishedTasks } from "./useClearFinishedTasks";
import { WorkRow, workKey } from "./WorkRow";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Of the page's height, how much the work at the top may take while there is a queue under it. */
const PINNED_SHARE = 0.45;

/**
 * Caps the area at the top to the whole cards that fit in its share of the page, so that the last one it shows is
 * never cut in half. Without a queue under it there is nothing to keep in reach, and it takes what it needs.
 */
function useWholeCards(capped: boolean, cards: number) {
  const page = useRef<HTMLDivElement>(null);
  const pinned = useRef<HTMLDivElement>(null);
  const [cap, setCap] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!capped || !page.current || !pinned.current) {
      setCap(undefined);
      return;
    }
    const area = pinned.current;
    const measure = () => {
      const room = page.current!.clientHeight * PINNED_SHARE;
      const style = getComputedStyle(area);
      const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth);
      const gap = parseFloat(style.rowGap) || 0;
      let height = padding;
      let fits = 0;
      for (const card of area.children) {
        const next = height + (fits > 0 ? gap : 0) + (card as HTMLElement).offsetHeight;
        if (next > room && fits > 0) break;
        height = next;
        fits += 1;
      }
      setCap(fits === area.children.length ? undefined : Math.ceil(height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(page.current);
    observer.observe(area);
    return () => observer.disconnect();
  }, [capped, cards]);
  return { page, pinned, cap };
}

/**
 * Work under way and what failed stay at the top, out of the list's way, so a long queue never pushes them off
 * screen. The queue scrolls under them, and what has finished is a count in the bar below until it is asked for.
 */
export function TasksPage() {
  const tasks = useTasks();
  const uploads = useUploadStore((state) => state.uploads);
  const clear = useClearFinishedTasks();
  const [showFinished, setShowFinished] = useState(false);
  const { pinned, queue, finished } = groupWork(tasks.data ?? [], uploads);
  const listed = showFinished ? finished : [];
  const below = queue.length > 0 || listed.length > 0;
  const { page, pinned: pinnedArea, cap } = useWholeCards(pinned.length > 0 && below, pinned.length);
  const uploading = uploads.some(isUploadActive);

  return (
    <div ref={page} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {tasks.isLoading ? <KagoLoading /> : null}
      {pinned.length > 0 ? (
        <div ref={pinnedArea} className={cn("flex scroll-fade flex-col gap-1.5 overflow-y-auto border-b border-line bg-elevated p-2.5", below ? "shrink-0" : "min-h-0")} style={{ maxHeight: cap }}>
          {uploading ? <UploadsNote /> : null}
          {pinned.map((work) => <WorkRow key={workKey(work)} work={work} />)}
        </div>
      ) : null}
      {below ? (
        <div className="flex min-h-0 flex-1 scroll-fade flex-col gap-1 overflow-y-auto p-2.5">
          {queue.length > 0 ? <h2 className="m-0 px-1 pt-0.5 pb-0.5 text-xs font-semibold text-muted">{t("Up next · {count}", { count: queue.length })}</h2> : null}
          {queue.map((work, index) => <WorkRow key={workKey(work)} work={work} position={index + 1} />)}
          {/* The bar below already says how many finished; a heading only sets them apart from a queue above them. */}
          {listed.length > 0 && queue.length > 0 ? <div className="h-2 shrink-0" /> : null}
          {listed.map((work) => <WorkRow key={workKey(work)} work={work} />)}
        </div>
      ) : null}
      {/* With finished work kept out of sight, what is empty is only what is under way. */}
      {tasks.data && pinned.length === 0 && !below ? <KagoEmptyState className="flex-1" icon={<ListChecks />} title={finished.length > 0 ? t("Nothing in progress") : t("No tasks right now")} /> : null}
      {finished.length > 0 ? (
        <KagoStatusBar>
          <Check className="size-3.5 text-success" />
          <span className="min-w-0 flex-1 truncate">{t("{count} finished", { count: finished.length })}</span>
          <KagoIconButton label={showFinished ? t("Hide finished") : t("Show finished")} size="sm" active={showFinished} onClick={() => setShowFinished((on) => !on)}>
            {showFinished ? <ChevronDown /> : <ChevronUp />}
          </KagoIconButton>
          <Button className="h-5 px-2 text-xs" onClick={() => void clear()}>
            {t("Clear")}
          </Button>
        </KagoStatusBar>
      ) : null}
    </div>
  );
}
