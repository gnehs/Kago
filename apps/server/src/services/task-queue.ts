import type { TaskPace as Pace, TaskType } from "@kago/contract";
import type { Db } from "../db/db.js";
import { row, rows } from "../db/db.js";
import { AppError } from "../lib/errors.js";
import { id, now } from "../lib/ids.js";
import type { EventPublisher } from "../ws/events.js";
import type { AuditService } from "./audit.service.js";
import { jobBusy, jobIdOf } from "./job-run.js";
import { laneTypes, nextToStart, type TaskLane } from "./task-kinds.js";
import { allowsTransition, taskTransitions, transitionTask, type Transition, type TaskTransition } from "./task-status.js";
import { finishedTaskStatuses, sqlStatuses, type Actor, type FileTask } from "./types.js";

const finishedStatuses = sqlStatuses(finishedTaskStatuses);
const finishedTaskMaxAgeSeconds = 7 * 24 * 60 * 60;

/**
 * The rows of the tasks table, through their life: queued, claimed by a lane's worker, moved along
 * `taskTransitions`, paused, resumed or cancelled by their owner, and forgotten once finished. What a task does
 * when it runs is `TaskService`'s.
 */
export class TaskQueue {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: EventPublisher
  ) {}

  /** Queues a fresh task and tells its owner. `auth` is what goes into its auth snapshot beside the actor. */
  add(actor: Actor, type: TaskType, sources: Array<{ rootSlug: string; path: string }>, destination: string | null, auth: Record<string, unknown>): FileTask {
    const ts = now();
    const task: FileTask = {
      id: id("task"),
      type,
      status: "queued",
      created_by: actor.id,
      sources_json: JSON.stringify(sources),
      destination,
      total_files: Math.max(sources.length, 1),
      processed_files: 0,
      total_bytes: 0,
      processed_bytes: 0,
      current_path: null,
      error_message: null,
      auth_snapshot_json: JSON.stringify({ actorId: actor.id, role: actor.role, ...auth }),
      created_at: ts,
      updated_at: ts,
      started_at: null,
      finished_at: null
    };
    this.insert(task);
    return task;
  }

  /** Queues a task again as it was, as the actor's. */
  clone(actor: Actor, task: FileTask): FileTask {
    const ts = now();
    const retryTask: FileTask = {
      ...task,
      id: id("task"),
      status: "queued",
      created_by: actor.id,
      processed_files: 0,
      processed_bytes: 0,
      current_path: null,
      error_message: null,
      auth_snapshot_json: JSON.stringify({ actorId: actor.id, role: actor.role, retriedFrom: task.id }),
      created_at: ts,
      updated_at: ts,
      started_at: null,
      finished_at: null
    };

    this.insert(retryTask);
    return retryTask;
  }

  /** Inserts the row and tells its owner. A second active run of one saved job is refused by the `job_id` index. */
  private insert(task: FileTask): void {
    try {
      this.db
        .prepare(
          `INSERT INTO tasks
          (id, type, status, created_by, sources_json, destination, total_files, processed_files, total_bytes,
           processed_bytes, current_path, error_message, auth_snapshot_json, created_at, updated_at, started_at, finished_at, job_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          task.id,
          task.type,
          task.status,
          task.created_by,
          task.sources_json,
          task.destination,
          task.total_files,
          task.processed_files,
          task.total_bytes,
          task.processed_bytes,
          task.current_path,
          task.error_message,
          task.auth_snapshot_json,
          task.created_at,
          task.updated_at,
          task.started_at,
          task.finished_at,
          jobIdOf(task)
        );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed: tasks.job_id")) throw jobBusy();
      throw error;
    }
    this.events.publish({ type: "task.created", userId: task.created_by, task });
  }

  list(actor: Actor): Array<FileTask & { pace?: Pace }> {
    type TaskRow = FileTask & { pace_fps: number | null; pace_height: number | null; job_id: string | null };
    const tasks =
      actor.role === "ADMIN"
        ? rows<TaskRow>(this.db.prepare("SELECT * FROM tasks WHERE cleared = 0 ORDER BY created_at DESC, rowid DESC LIMIT 200").all())
        : rows<TaskRow>(this.db.prepare("SELECT * FROM tasks WHERE cleared = 0 AND created_by = ? ORDER BY created_at DESC, rowid DESC LIMIT 200").all(actor.id));
    return tasks.map(({ pace_fps, pace_height, job_id, ...task }) =>
      task.status === "running" && pace_fps !== null ? { ...task, pace: { fps: pace_fps, height: pace_height } } : task
    );
  }

  get(taskId: string): FileTask {
    const found = row<FileTask & { job_id: string | null }>(this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId));
    if (!found) throw new AppError(404, "Task not found", "TASK_NOT_FOUND");
    // The job is named in the destination too; the column is only there to hold a job to one active run.
    const { job_id, ...task } = found;
    return task;
  }

  /** The task, when the actor may see it: its owner does, and an admin. */
  getForActor(actor: Actor, taskId: string): FileTask {
    const task = this.get(taskId);
    if (actor.role === "ADMIN" || task.created_by === actor.id) return task;
    this.audit.write({
      actorType: "user",
      actorId: actor.id,
      action: "permission_denied",
      target: { action: "task_access", taskId: task.id },
      result: "denied"
    });
    throw new AppError(403, "Task access denied", "TASK_ACCESS_DENIED", true);
  }

  /**
   * Moves a task along `taskTransitions` and tells whoever can see it. False, with the row untouched, when the task's
   * status does not allow the move.
   */
  transition<N extends TaskTransition>(taskId: string, name: N, ...[error]: N extends "fail" ? [error: string] : []): boolean {
    if (!transitionTask(this.db, taskId, name, error)) return false;
    const { tell }: Transition = taskTransitions[name];
    if (!tell) return true;
    const task = this.get(taskId);
    if (tell === "task.done") this.events.publish({ type: "task.done", userId: task.created_by, taskId });
    else if (tell === "task.failed") this.events.publish({ type: "task.failed", userId: task.created_by, taskId, error: error! });
    else this.events.publish({ type: "task.progress", userId: task.created_by, taskId, patch: Object.fromEntries(tell.map((field) => [field, task[field]])) });
    return true;
  }

  /** Takes the oldest task of the lane that may start: see `nextToStart`. */
  claimNext(lane: TaskLane): FileTask | null {
    const types = laneTypes(lane);
    const queued = `status = 'queued' AND type IN (${types.map(() => "?").join(", ")})`;
    // Asked every second by every worker, and nearly always answered with nothing.
    if (!this.db.prepare(`SELECT 1 FROM tasks WHERE ${queued} LIMIT 1`).get(...types)) return null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // A conversion claims no paths: it is taken in turn, and the many a saved job queues are not read through for the other lanes.
      const media = laneTypes("media");
      const active =
        lane === "media"
          ? this.db.prepare(`SELECT * FROM tasks WHERE ${queued} ORDER BY created_at ASC, rowid ASC LIMIT 1`).all(...types)
          : this.db.prepare(`SELECT * FROM tasks WHERE status IN ('queued', 'running', 'cancelling') AND type NOT IN (${media.map(() => "?").join(", ")}) ORDER BY created_at ASC, rowid ASC`).all(...media);
      const task = nextToStart(lane, rows<FileTask>(active));
      if (task) this.transition(task.id, "start");
      this.db.exec("COMMIT");
      return task ? this.get(task.id) : null;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  cancel(actor: Actor, taskId: string): FileTask {
    const task = this.getForActor(actor, taskId);
    if (task.status === "cancelled" || task.status === "cancelling") return task;
    if (!allowsTransition(task.status, "cancel") && !allowsTransition(task.status, "stop")) {
      throw new AppError(409, "Only queued, paused, or running tasks can be cancelled", "TASK_CANCEL_NOT_ALLOWED");
    }
    // In this order, a task that starts running in between is still stopped.
    if (!this.transition(taskId, "cancel")) this.transition(taskId, "stop");
    this.audit.write({ actorType: "user", actorId: actor.id, action: "task_cancel", target: { taskId }, result: "success" });
    return this.get(taskId);
  }

  pause(actor: Actor, taskId: string): FileTask {
    const task = this.getForActor(actor, taskId);
    if (task.status === "paused") return task;
    if (!allowsTransition(task.status, "pause")) {
      throw new AppError(409, "Only queued tasks can be paused", "TASK_PAUSE_NOT_ALLOWED");
    }
    if (!this.transition(taskId, "pause") && this.get(taskId).status !== "paused") throw new AppError(409, "Task can no longer be paused", "TASK_PAUSE_NOT_ALLOWED");
    this.audit.write({ actorType: "user", actorId: actor.id, action: "task_pause", target: { taskId }, result: "success" });
    return this.get(taskId);
  }

  resume(actor: Actor, taskId: string): FileTask {
    const task = this.getForActor(actor, taskId);
    if (task.status === "queued") return task;
    if (!allowsTransition(task.status, "resume")) {
      throw new AppError(409, "Only paused tasks can be resumed", "TASK_RESUME_NOT_ALLOWED");
    }
    if (!this.transition(taskId, "resume") && this.get(taskId).status !== "queued") throw new AppError(409, "Task can no longer be resumed", "TASK_RESUME_NOT_ALLOWED");
    this.audit.write({ actorType: "user", actorId: actor.id, action: "task_resume", target: { taskId }, result: "success" });
    return this.get(taskId);
  }

  failRunning(taskId: string, errorMessage = "Worker failed before executing task"): void {
    const task = this.get(taskId);
    // Not running any more, or asked to stop since it was read: a task asked to stop has stopped now.
    if (!this.transition(taskId, "fail", errorMessage)) {
      this.transition(taskId, "settle");
      return;
    }
    this.audit.write({
      actorType: "system",
      action: "task_failed",
      target: { taskId, type: task.type },
      result: "failure"
    });
  }

  /** Forgets the finished tasks the actor can see. */
  async clearFinished(actor: Actor): Promise<{ cleared: number }> {
    const cleared = await this.forgetFinished(now(), actor.role === "ADMIN" ? undefined : actor.id);
    this.audit.write({ actorType: "user", actorId: actor.id, action: "tasks_clear", target: { count: cleared }, result: "success" });
    return { cleared };
  }

  /** Finished tasks are only history; forget the ones that ended more than a week ago. */
  pruneFinished(): Promise<number> {
    return this.forgetFinished(now() - finishedTaskMaxAgeSeconds);
  }

  private async forgetFinished(endedBy: number, createdBy?: string): Promise<number> {
    const finished = `status IN (${finishedStatuses}) AND COALESCE(finished_at, updated_at) <= ?`;
    // A sync or auto-convert job reads the outcome of its last run from that task, so that one stays, only out of the list.
    const kept = "(id IN (SELECT last_task_id FROM sync_jobs WHERE last_task_id IS NOT NULL) OR id IN (SELECT last_task_id FROM convert_jobs WHERE last_task_id IS NOT NULL))";
    const tasks = rows<{ id: string; type: string; cleared: number; kept: number }>(
      createdBy
        ? this.db.prepare(`SELECT id, type, cleared, ${kept} AS kept FROM tasks WHERE ${finished} AND created_by = ?`).all(endedBy, createdBy)
        : this.db.prepare(`SELECT id, type, cleared, ${kept} AS kept FROM tasks WHERE ${finished}`).all(endedBy)
    );
    for (const task of tasks) {
      if (task.kept) {
        this.db.prepare("UPDATE tasks SET cleared = 1 WHERE id = ?").run(task.id);
        continue;
      }
      this.db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
    }
    // One cleared earlier was already out of the list, whether or not its job has moved on since.
    return tasks.filter((task) => !task.cleared).length;
  }
}
