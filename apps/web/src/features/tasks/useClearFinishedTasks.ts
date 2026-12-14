import { useQueryClient } from "@tanstack/react-query";
import { keys } from "@/api/keys";
import { api } from "@/api/client";
import { run } from "@/lib/run";
import { toast } from "@/stores/toast";
import { clearEndedUploads } from "@/stores/uploads";
import { t } from "@/lib/i18n";

/** Clears the finished tasks and this tab's ended uploads; shared by the tasks window and the top bar's popover. */
export function useClearFinishedTasks() {
  const queryClient = useQueryClient();
  return () =>
    run(async () => {
      clearEndedUploads();
      await api("/api/tasks", { method: "DELETE" });
      await queryClient.invalidateQueries({ queryKey: keys.tasks() });
      toast(t("Finished tasks cleared"));
    }, t("Couldn’t clear the tasks"));
}
