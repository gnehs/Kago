import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../config/env.js";
import { id, now } from "../lib/ids.js";
import { logger } from "../lib/logger.js";
import { AuditService, classAuditRows, placeAuditRows } from "../services/audit.service.js";
import { jobIdOf } from "../services/job-run.js";
import { transitionAll } from "../services/task-status.js";
import { activeTaskStatuses, isActiveTaskStatus, sqlStatuses, type FileTask } from "../services/types.js";

export type Db = DatabaseSync;

export function openDb(env: Env, options: { interruptRunningTasks?: boolean } = {}): Db {
  const dbPath = path.join(env.appDataDir, "app.db");
  const schemaPath = path.join(import.meta.dirname, "schema.sql");
  const db = new DatabaseSync(dbPath);
  const schema = fs.readFileSync(schemaPath, "utf8");

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  db.exec(schema);
  addMissingColumns(db, "users", { avatar_at: "INTEGER" });
  addMissingColumns(db, "roots", { provider: "TEXT NOT NULL DEFAULT 'local'", config: "TEXT" });
  addMissingColumns(db, "external_apps", { embed: "INTEGER NOT NULL DEFAULT 0", auth_user: "TEXT", auth_secret: "TEXT" });
  addMissingColumns(db, "sessions", { identity_id: "TEXT", oidc_refresh: "TEXT", oidc_checked_at: "INTEGER" });
  addMissingColumns(db, "group_members", { source: "TEXT" });
  // Links made before this have none, and are copied again only once they are given a new token.
  addMissingColumns(db, "share_links", { token_sealed: "TEXT" });
  // Until folders could be looked through, a link to a folder was always one to upload into, and every other link was to a file.
  addMissingColumns(db, "share_links", { kind: "TEXT NOT NULL DEFAULT 'file'" });
  db.exec("UPDATE share_links SET kind = 'folder' WHERE kind <> 'folder' AND json_extract(permission_json, '$.mode') = 'upload_only'");
  // Items trashed before this have none, and are listed one by one with their size unknown.
  addMissingColumns(db, "trash_items", { kind: "TEXT", size: "INTEGER", item_count: "INTEGER", deletion_id: "TEXT" });
  // Rows from before these have no class and no run: they are placed below, once the indexes are there.
  addMissingColumns(db, "audit_logs", {
    category: "TEXT",
    signal: "TEXT NOT NULL DEFAULT 'normal'",
    subject: "TEXT",
    run_id: "TEXT",
    run_count: "INTEGER NOT NULL DEFAULT 1",
    run_first_at: "INTEGER",
    run_folders: "TEXT",
    head: "INTEGER NOT NULL DEFAULT 1"
  });
  addAuditIndexes(db);
  addMissingColumns(db, "tasks", { cleared: "INTEGER NOT NULL DEFAULT 0", pace_fps: "REAL", pace_height: "INTEGER", phase: "TEXT", job_id: "TEXT" });
  // Runs kept from before these were told why they failed, or when they began, return null for each.
  addMissingColumns(db, "convert_runs", { skipped: "INTEGER NOT NULL DEFAULT 0", began_at: "INTEGER", error_code: "TEXT", error_detail: "TEXT" });
  addMissingColumns(db, "convert_run_files", { error_code: "TEXT", error_detail: "TEXT", skip_reason: "TEXT" });
  addMissingColumns(db, "sync_runs", { began_at: "INTEGER", error_code: "TEXT", error_detail: "TEXT" });
  holdJobsToOneActiveRun(db);
  migratePermissionLevels(db);
  migratePermissionLocations(db);
  // There was once a guest role, which was allowed exactly what a standard user is.
  db.exec("UPDATE users SET role = 'USER' WHERE role = 'GUEST'");
  dropRsync(db);
  // Zip downloads were once written whole by a task before the browser fetched them; they now stream as they are asked for.
  db.exec("DELETE FROM tasks WHERE type = 'download_zip'");
  // Thumbnails were once drawn ahead by a task; they are drawn when they are first asked for.
  db.exec("DELETE FROM tasks WHERE type = 'thumbnail'");
  // Kago once kept tags of its own beside the ones kept on the files. Only the latter are left.
  db.exec("DROP TABLE IF EXISTS file_tags; DROP TABLE IF EXISTS tags");
  // What an auto-convert had done was once kept apart from the folders; the destination now tells it.
  db.exec("DROP TABLE IF EXISTS convert_job_files");
  // A person's list of tags was first kept under another name, and so was the note of a file's tags being changed.
  db.exec(`
    UPDATE user_settings SET settings_json = json_remove(json_set(settings_json, '$.tags', json_extract(settings_json, '$.finderTags')), '$.finderTags')
    WHERE json_type(settings_json, '$.finderTags') IS NOT NULL;
    UPDATE audit_logs SET action = 'tag_update' WHERE action = 'finder_tag_update'
  `);
  // The top of a remote location once went on the Shelf with no name at all; it goes by the location's name.
  db.exec("UPDATE shelf_items SET name = (SELECT name FROM roots WHERE roots.id = shelf_items.root_id) WHERE path = '/' AND name = ''");
  placeAuditRowsAloud(db);
  classAuditRows(db);
  if (options.interruptRunningTasks ?? true) {
    transitionAll(db, "interrupt");
    // The worker that was to let go of these is gone, so they have stopped.
    transitionAll(db, "settle");
  }

  return db;
}

/** Placing a large log takes seconds (about 6 s for 500 000 rows) before the server listens, so it says so. */
function placeAuditRowsAloud(db: Db): void {
  const { waiting } = db.prepare("SELECT COUNT(*) AS waiting FROM audit_logs WHERE run_id IS NULL").get() as { waiting: number };
  if (waiting === 0) return;
  logger.info(`placing ${waiting} audit log rows in runs; the server listens once this is done`);
  const started = Date.now();
  placeAuditRows(db);
  logger.info(`placed ${waiting} audit log rows in runs in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

/**
 * What the audit page reads by. Each is kept to the rows that are listed (a run's head), which is most of what the log
 * holds once thumbnails and other bursts have folded. The tip index is how a new row finds the run it joins.
 */
function addAuditIndexes(db: Db): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_audit_head ON audit_logs(created_at DESC, id DESC) WHERE head = 1;
    CREATE INDEX IF NOT EXISTS idx_audit_important ON audit_logs(created_at DESC, id DESC) WHERE head = 1 AND signal = 'normal';
    CREATE INDEX IF NOT EXISTS idx_audit_problem ON audit_logs(created_at DESC, id DESC) WHERE head = 1 AND result <> 'success';
    CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_logs(category, created_at DESC, id DESC) WHERE head = 1;
    CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action, created_at DESC, id DESC) WHERE head = 1;
    CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_logs(actor_type, actor_id, created_at DESC, id DESC) WHERE head = 1;
    CREATE INDEX IF NOT EXISTS idx_audit_run ON audit_logs(run_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_tip ON audit_logs(actor_type, actor_id, action, result, signal, created_at DESC) WHERE head = 1;
    CREATE INDEX IF NOT EXISTS idx_audit_unplaced ON audit_logs(created_at, id) WHERE run_id IS NULL;
  `);
}

/** `CREATE TABLE IF NOT EXISTS` leaves an older database's tables as they were; columns added since are added here. */
function addMissingColumns(db: Db, table: string, columns: Record<string, string>): void {
  const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name));
  for (const [name, definition] of Object.entries(columns)) {
    if (existing.has(name)) continue;
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    } catch (error) {
      // The task worker opens the database at the same moment and may have added it first.
      if (!(error instanceof Error && error.message.includes("duplicate column"))) throw error;
    }
  }
}

/**
 * Makes the index that lets a job have one active run at a time, and before it names the job of each task that was a
 * run of one. Where a job already had more than one active run, the one the job points at keeps the name, or else the
 * newest; the others run on as tasks of no job, since stopping them would undo work nobody asked to undo.
 */
function holdJobsToOneActiveRun(db: Db): void {
  const indexed = () => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_tasks_active_job'").get());
  if (indexed()) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // The task worker opens the database at the same moment and may have made it while this waited for the lock.
    if (!indexed()) {
      const pointedAt = new Set(
        (db.prepare("SELECT last_task_id AS id FROM sync_jobs UNION SELECT last_task_id FROM convert_jobs").all() as Array<{ id: string | null }>).map((job) => job.id)
      );
      const runs = db.prepare("SELECT id, type, status, destination FROM tasks WHERE type IN ('sync', 'convert') AND job_id IS NULL ORDER BY created_at DESC, rowid DESC").all() as Array<
        Pick<FileTask, "id" | "type" | "status" | "destination">
      >;
      const active = new Map<string, string>();
      for (const run of runs) {
        const jobId = jobIdOf(run);
        if (!jobId || !isActiveTaskStatus(run.status)) continue;
        if (!active.has(jobId) || pointedAt.has(run.id)) active.set(jobId, run.id);
      }
      const name = db.prepare("UPDATE tasks SET job_id = ? WHERE id = ?");
      for (const run of runs) {
        const jobId = jobIdOf(run);
        if (jobId && (!isActiveTaskStatus(run.status) || active.get(jobId) === run.id)) name.run(jobId, run.id);
      }
      db.exec(`CREATE UNIQUE INDEX idx_tasks_active_job ON tasks(job_id) WHERE status IN (${sqlStatuses(activeTaskStatuses)})`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Rules used to allow and deny fifteen separate actions; each now grants one level. A rule that allowed any change
 * becomes `edit`, one that only allowed looking becomes `view`, and one that allowed nothing is dropped, as are the
 * rules share links used to carry. Denies have no counterpart: what a rule denied is no longer held back by it.
 */
function migratePermissionLevels(db: Db): void {
  const columns = () => new Set((db.prepare("PRAGMA table_info(permission_rules)").all() as Array<{ name: string }>).map((column) => column.name));
  if (!columns().has("allow_json")) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // The task worker opens the database at the same moment and may have migrated it while this waited for the lock.
    if (columns().has("allow_json")) {
      addMissingColumns(db, "permission_rules", { level: "TEXT NOT NULL DEFAULT 'view'" });
      const setLevel = db.prepare("UPDATE permission_rules SET level = ? WHERE id = ?");
      const remove = db.prepare("DELETE FROM permission_rules WHERE id = ?");
      const changing = new Set(["upload", "create_folder", "rename", "move", "delete", "manage_tags", "compress", "extract"]);
      for (const rule of db.prepare("SELECT id, principal_type, allow_json, deny_json FROM permission_rules").all() as Array<{ id: string; principal_type: string; allow_json: string; deny_json: string }>) {
        const denied = new Set(JSON.parse(rule.deny_json) as string[]);
        const allowed = (JSON.parse(rule.allow_json) as string[]).filter((action) => !denied.has(action));
        if (rule.principal_type === "share_link" || allowed.length === 0) remove.run(rule.id);
        else setLevel.run(allowed.some((action) => changing.has(action)) ? "edit" : "view", rule.id);
      }
      db.exec("ALTER TABLE permission_rules DROP COLUMN allow_json");
      db.exec("ALTER TABLE permission_rules DROP COLUMN deny_json");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Rules used to be written for a path inside a location; each is now for a whole location. A rule for a subfolder
 * is dropped rather than widened to the location around it, which would hand out more than it ever granted, and so
 * is one kept to a folder without what is under it. Each rule dropped is written to the audit log. Of several rules
 * a user or group is left with in one location, the highest stays.
 */
function migratePermissionLocations(db: Db): void {
  const columns = () => new Set((db.prepare("PRAGMA table_info(permission_rules)").all() as Array<{ name: string }>).map((column) => column.name));
  if (!columns().has("path_prefix")) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // The task worker opens the database at the same moment and may have migrated it while this waited for the lock.
    if (columns().has("path_prefix")) {
      const audit = new AuditService(db);
      const narrow = db.prepare("SELECT * FROM permission_rules WHERE path_prefix != '/' OR recursive = 0").all() as Array<{
        principal_type: string;
        principal_id: string;
        root_id: string;
        path_prefix: string;
        level: string;
      }>;
      for (const rule of narrow) {
        const target = { principalType: rule.principal_type, principalId: rule.principal_id, level: rule.level, deleted: true, note: "Permissions are set per location" };
        audit.write({ actorType: "system", action: "permission_change", rootId: rule.root_id, path: rule.path_prefix, target, result: "success" });
      }
      db.exec(`
        CREATE TABLE permission_rules_per_location (
          id TEXT PRIMARY KEY,
          principal_type TEXT NOT NULL,
          principal_id TEXT NOT NULL,
          root_id TEXT NOT NULL,
          level TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (principal_type, principal_id, root_id),
          FOREIGN KEY (root_id) REFERENCES roots(id) ON DELETE CASCADE
        );
        INSERT OR IGNORE INTO permission_rules_per_location (id, principal_type, principal_id, root_id, level, created_at, updated_at)
          SELECT id, principal_type, principal_id, root_id, level, created_at, updated_at FROM permission_rules
          WHERE path_prefix = '/' AND recursive != 0
          ORDER BY level = 'edit' DESC, created_at DESC;
        DROP TABLE permission_rules;
        ALTER TABLE permission_rules_per_location RENAME TO permission_rules;
      `);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Syncs could once reach another machine over rsync. The jobs that did, and the tasks that ran them, can no longer run and are dropped. */
function dropRsync(db: Db): void {
  db.exec(`
    DELETE FROM sync_jobs WHERE json_extract(source_json, '$.kind') = 'rsync' OR json_extract(destination_json, '$.kind') = 'rsync';
    DELETE FROM tasks WHERE type IN ('rsync_pull', 'rsync_push')
      OR (type = 'sync' AND 'rsync' IN (json_extract(destination, '$.sync.source.kind'), json_extract(destination, '$.sync.destination.kind')));
  `);
}

export function row<T>(value: unknown): T | null {
  return (value as T | undefined) ?? null;
}

export function rows<T>(value: unknown[]): T[] {
  return value as T[];
}
