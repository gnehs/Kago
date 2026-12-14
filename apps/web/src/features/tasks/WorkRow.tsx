import type { Work } from "@/lib/workModel";
import type { Upload } from "@/stores/uploads";
import { TaskRow } from "./TaskRow";
import { UploadRow } from "./UploadRow";

export const workKey = (work: Work<Upload>) => (work.kind === "task" ? work.task.id : `upload:${work.upload.id}`);

/** A task or an upload, each as the card its state gives it. `position` is a queued task's place in the queue. */
export function WorkRow({ work, position }: { work: Work<Upload>; position?: number }) {
  return work.kind === "task" ? <TaskRow task={work.task} position={position} /> : <UploadRow upload={work.upload} />;
}
