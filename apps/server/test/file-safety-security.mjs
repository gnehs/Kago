import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import fsp from "node:fs/promises";
import fs from "node:fs";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openDb } from "../src/db/db.ts";
import { convertSpecSchema } from "../src/lib/convert.ts";
import { renameFree } from "../src/lib/partials.ts";
import { SecretBox } from "../src/lib/secret-box.ts";
import { AuditService } from "../src/services/audit.service.ts";
import { AuthService } from "../src/services/auth.service.ts";
import { convertJobOptionsSchema } from "../src/services/convert.service.ts";
import { FsService } from "../src/services/fs.service.ts";
import { liesWithin, PathService } from "../src/services/path.service.ts";
import { PermissionService } from "../src/services/permission.service.ts";
import { PreferenceService } from "../src/services/preference.service.ts";
import { RootService } from "../src/services/root.service.ts";
import { StorageService } from "../src/services/storage.service.ts";
import { taskKinds } from "../src/services/task-kinds.ts";
import { TaskService } from "../src/services/task.service.ts";
import { RcloneClient, rcloneSocketPath } from "../src/storage/rclone-client.ts";
import { RemoteStorage } from "../src/storage/remote-storage.ts";
import { testEnv } from "./helpers.mjs";

/**
 * Tasks run here in the test's own thread, the way a task worker runs them, so that what the disk does can be
 * changed underneath them: a rename that finds another disk, a copy that fails half way.
 */
async function harness(t, folders = ["family", "other"]) {
  // Spelled the way the disk has it, as tasks see their paths: the temp dir may lie behind a symlink.
  const baseDir = await fsp.realpath(await mkdtemp(path.join(tmpdir(), "kago-file-safety.")));
  const dataDir = path.join(baseDir, "data");
  const appDataDir = path.join(baseDir, "app-data");
  for (const folder of folders) await mkdir(path.join(dataDir, folder), { recursive: true });
  for (const folder of ["trash", "temp"]) await mkdir(path.join(appDataDir, folder), { recursive: true });
  const env = testEnv({ dataDir, appDataDir });
  const db = openDb(env);
  const events = { publish() {} };
  const audit = new AuditService(db);
  const roots = new RootService(db, dataDir, new SecretBox(appDataDir));
  roots.syncFromDataDir();
  const remote = new RemoteStorage(new RcloneClient(rcloneSocketPath(appDataDir)), roots, env);
  const storage = new StorageService(remote);
  const paths = new PathService(roots, remote);
  const permissions = new PermissionService(db, audit);
  const preferences = new PreferenceService(db, roots, paths, events);
  const fsService = new FsService(paths, permissions, audit, storage, appDataDir, preferences);
  const tasks = new TaskService(db, paths, permissions, audit, events, appDataDir, storage, preferences);
  const user = await new AuthService(db, env).createUser({ email: "admin@example.test", password: "fake-admin-password-123", displayName: "Admin", role: "ADMIN" }, true);
  const actor = { id: user.id, email: user.email, displayName: "Admin", role: "ADMIN", disabled: false };
  const restore = patchable();
  t.after(async () => {
    restore();
    db.close();
    await chmodAll(baseDir);
    await rm(baseDir, { recursive: true, force: true });
  });
  const run = async (type, sources, destination, conflicts) => {
    const created = await tasks.create(actor, { type, sources, ...(destination ? { destination } : {}), ...(conflicts ? { options: { conflicts } } : {}) });
    const claimed = tasks.queue.claimNext(taskKinds[type].lane);
    assert.equal(claimed.id, created.id);
    await tasks.runTask(claimed, actor);
    return tasks.queue.get(created.id);
  };
  const trashed = () => db.prepare("SELECT * FROM trash_items WHERE restored_at IS NULL").all();
  return { dataDir, appDataDir, db, tasks, fsService, actor, roots, paths, run, trashed, family: path.join(dataDir, "family"), other: path.join(dataDir, "other") };
}

/** Puts back every fs function a test swapped out. */
function patchable() {
  const originals = { ...fsp };
  return () => Object.assign(fsp, originals);
}

/** Numbers files the way network and union mounts may, with all 64 bits, of which a plain stat keeps 53. */
function numberFilesLarge() {
  for (const ask of ["lstat", "stat"]) {
    const original = fsp[ask];
    fsp[ask] = async (target, options) => {
      const { ino } = await original(target, { bigint: true });
      const large = (1n << 62n) + (ino % 256n);
      return Object.assign(await original(target, options), { ino: options?.bigint ? large : Number(large) });
    };
  }
}

const fail = (code) => Object.assign(new Error(`simulated ${code}`), { code });
const read = (file) => readFile(file, "utf8");
const exists = (file) => stat(file).then(() => true, () => false);

/** Folders a test made read-only are opened up again, or they could not be removed. */
async function chmodAll(dir) {
  await chmod(dir, 0o755).catch(() => undefined);
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) await chmodAll(path.join(dir, entry.name));
}

/** Puts a file at `target` as something is being written beside it to take that name, as another writer, or another spelling on a volume that does not mind the case, does. */
function takenMeanwhile(t, target, content) {
  const open = fs.open;
  fs.open = (file, ...rest) => {
    if (path.dirname(String(file)) === path.dirname(target) && path.basename(String(file)).startsWith(".kago-copy-")) fs.writeFileSync(target, content);
    return open(file, ...rest);
  };
  t.after(() => {
    fs.open = open;
  });
}

/** Makes every rename from under `from` into `to` find another disk, as a move between two mounts does. */
function acrossDisks(from, to) {
  const rename = fsp.rename;
  fsp.rename = async (source, target) => {
    if (String(source).startsWith(from) && String(target).startsWith(to)) throw fail("EXDEV");
    return rename(source, target);
  };
}

test("a replacement leaves nothing hidden behind, and puts back what it replaces when it can't take its place", async (t) => {
  const { run, family, other } = await harness(t);
  await writeFile(path.join(family, "report.txt"), "new report");
  await writeFile(path.join(other, "report.txt"), "old report");
  await mkdir(path.join(family, "album"));
  await writeFile(path.join(family, "album", "a.txt"), "new album");
  await mkdir(path.join(other, "album"));
  await writeFile(path.join(other, "album", "b.txt"), "old album");

  // The one renamed into place fails: what was there is back, and the source is untouched.
  const rename = fsp.rename;
  fsp.rename = async (source, target) => {
    if (path.basename(String(target)) === "report.txt" && path.dirname(String(target)) === other && path.basename(path.dirname(String(source))) !== "old") throw fail("EIO");
    return rename(source, target);
  };
  assert.equal((await run("copy", [{ rootSlug: "family", path: "/report.txt" }], { rootSlug: "other", path: "/" }, { "report.txt": "replace" })).status, "failed");
  assert.equal((await run("move", [{ rootSlug: "family", path: "/report.txt" }], { rootSlug: "other", path: "/" }, { "report.txt": "replace" })).status, "failed");
  fsp.rename = rename;
  assert.equal(await read(path.join(other, "report.txt")), "old report");
  assert.equal(await read(path.join(family, "report.txt")), "new report");
  assert.deepEqual((await readdir(other)).sort(), ["album", "report.txt"]);

  assert.equal((await run("copy", [{ rootSlug: "family", path: "/report.txt" }], { rootSlug: "other", path: "/" }, { "report.txt": "replace" })).status, "done");
  assert.equal((await run("move", [{ rootSlug: "family", path: "/album" }], { rootSlug: "other", path: "/" }, { album: "replace" })).status, "done");
  assert.equal(await read(path.join(other, "report.txt")), "new report");
  assert.deepEqual(await readdir(path.join(other, "album")), ["a.txt"]);
  assert.deepEqual((await readdir(other)).sort(), ["album", "report.txt"]);
  assert.equal(await exists(path.join(family, "album")), false);
});

test("what a replacement cut short by a restart left is put back, and what an older Kago hid is shown", async (t) => {
  const { run, family, other } = await harness(t);
  await writeFile(path.join(family, "incoming.txt"), "incoming");
  // Set aside, with nothing in its place yet: it goes back.
  await mkdir(path.join(other, ".kago-replace-1000-temp_aa", "old"), { recursive: true });
  await writeFile(path.join(other, ".kago-replace-1000-temp_aa", "old", "photo.txt"), "old photo");
  // Set aside after its replacement arrived: it goes.
  await mkdir(path.join(other, ".kago-replace-1000-temp_bb", "old"), { recursive: true });
  await writeFile(path.join(other, ".kago-replace-1000-temp_bb", "old", "landed.txt"), "replaced");
  await writeFile(path.join(other, "landed.txt"), "replacement");
  // What an older Kago had renamed aside before it deleted the one in the way.
  await writeFile(path.join(other, ".kago-replace-temp_0123456789abcdef01234567"), "moved source");

  assert.equal((await run("copy", [{ rootSlug: "family", path: "/incoming.txt" }], { rootSlug: "other", path: "/" })).status, "done");
  assert.deepEqual((await readdir(other)).sort(), ["Recovered", "incoming.txt", "landed.txt", "photo.txt"]);
  assert.equal(await read(path.join(other, "photo.txt")), "old photo");
  assert.equal(await read(path.join(other, "landed.txt")), "replacement");
  assert.equal(await read(path.join(other, "Recovered")), "moved source");
});

test("a move to another disk leaves in the source what arrived or changed while it was copied", async (t) => {
  const { run, family, other } = await harness(t);
  const album = path.join(family, "album");
  await mkdir(path.join(album, "inner"), { recursive: true });
  await writeFile(path.join(album, "a.txt"), "a");
  await writeFile(path.join(album, "inner", "b.txt"), "b");
  acrossDisks(family, other);
  const copyFile = fsp.copyFile;
  fsp.copyFile = async (source, target, mode) => {
    await copyFile(source, target, mode);
    if (path.basename(String(source)) === "a.txt") {
      await writeFile(path.join(album, "late.txt"), "arrived meanwhile");
      await writeFile(path.join(album, "a.txt"), "changed meanwhile");
    }
  };
  assert.equal((await run("move", [{ rootSlug: "family", path: "/album" }], { rootSlug: "other", path: "/" })).status, "done");
  assert.equal(await read(path.join(other, "album", "a.txt")), "a");
  assert.equal(await read(path.join(other, "album", "inner", "b.txt")), "b");
  assert.deepEqual((await readdir(album)).sort(), ["a.txt", "late.txt"]);
  assert.equal(await read(path.join(album, "a.txt")), "changed meanwhile");
});

test("a copy that fails takes its partial target with it, but never a folder it was merging into", async (t) => {
  const { run, family, other } = await harness(t);
  const docs = path.join(family, "docs");
  await mkdir(path.join(docs, "deep"), { recursive: true });
  await writeFile(path.join(docs, "a.txt"), "a");
  await writeFile(path.join(docs, "deep", "bad.txt"), "bad");
  const copyFile = fsp.copyFile;
  fsp.copyFile = async (source, target, mode) => {
    if (path.basename(String(source)) === "bad.txt") throw fail("EIO");
    return copyFile(source, target, mode);
  };
  assert.equal((await run("copy", [{ rootSlug: "family", path: "/docs" }], { rootSlug: "other", path: "/" })).status, "failed");
  assert.deepEqual(await readdir(other), []);

  await mkdir(path.join(other, "docs"));
  await writeFile(path.join(other, "docs", "kept.txt"), "kept");
  assert.equal((await run("copy", [{ rootSlug: "family", path: "/docs" }], { rootSlug: "other", path: "/" }, { docs: "merge_keep" })).status, "failed");
  assert.equal(await read(path.join(other, "docs", "kept.txt")), "kept");
  assert.equal(await exists(path.join(other, "docs", "deep")), false);
});

test("a read-only folder is copied, and keeps its mode", { skip: process.getuid?.() === 0 && "root may write anywhere" }, async (t) => {
  const { run, family, other } = await harness(t);
  const locked = path.join(family, "locked");
  await mkdir(locked);
  await writeFile(path.join(locked, "a.txt"), "a");
  await chmod(locked, 0o555);
  assert.equal((await run("copy", [{ rootSlug: "family", path: "/locked" }], { rootSlug: "other", path: "/" })).status, "done");
  assert.equal(await read(path.join(other, "locked", "a.txt")), "a");
  assert.equal((await stat(path.join(other, "locked"))).mode & 0o777, 0o555);
});

test("throwing away to another disk is recorded when it lands, and leaves nothing untracked when it doesn't", async (t) => {
  const { run, trashed, family } = await harness(t);
  const trash = path.join(family, ".kago-trash");
  await mkdir(path.join(family, "album"));
  await writeFile(path.join(family, "album", "a.txt"), "a");
  acrossDisks(path.join(family, "album"), trash);

  const copyFile = fsp.copyFile;
  fsp.copyFile = async () => {
    throw fail("ENOSPC");
  };
  assert.equal((await run("delete_to_trash", [{ rootSlug: "family", path: "/album" }])).status, "failed");
  fsp.copyFile = copyFile;
  assert.deepEqual(trashed(), []);
  assert.deepEqual(await readdir(trash), []);
  assert.equal(await read(path.join(family, "album", "a.txt")), "a");

  // Copied whole, but the source could not all be removed: it is in the trash, and can be restored from there.
  const unlink = fsp.unlink;
  fsp.unlink = async () => {
    throw fail("EACCES");
  };
  assert.equal((await run("delete_to_trash", [{ rootSlug: "family", path: "/album" }])).status, "failed");
  fsp.unlink = unlink;
  const [item] = trashed();
  assert.ok(item, "the trash item is recorded");
  assert.equal(await read(path.join(item.trash_path, "a.txt")), "a");
});

test("a restore makes its folder again, and goes beside what has taken its name", async (t) => {
  const { run, trashed, family } = await harness(t);
  await mkdir(path.join(family, "album", "2024"), { recursive: true });
  await writeFile(path.join(family, "album", "2024", "photo.txt"), "photo");
  await writeFile(path.join(family, "Note.txt"), "old note");
  assert.equal((await run("delete_to_trash", [{ rootSlug: "family", path: "/album/2024/photo.txt" }, { rootSlug: "family", path: "/Note.txt" }])).status, "done");
  await rm(path.join(family, "album"), { recursive: true });
  // Only the case differs, which a volume that does not mind it cannot tell apart.
  await writeFile(path.join(family, "note.txt"), "new note");

  const items = trashed();
  assert.equal((await run("restore_trash", items.map((item) => ({ rootSlug: "trash", path: item.id })))).status, "done");
  assert.equal(await read(path.join(family, "album", "2024", "photo.txt")), "photo");
  assert.equal(await read(path.join(family, "note.txt")), "new note");
  assert.equal(await read(path.join(family, "Note 2.txt")), "old note");
  assert.deepEqual(trashed(), []);
});

test("a move never takes the place of what a volume that does not mind the case finds under its name", async (t) => {
  const { run, family, other } = await harness(t);
  await writeFile(path.join(family, "Photo.txt"), "arriving");
  await writeFile(path.join(other, "photo.txt"), "already there");
  if (!(await exists(path.join(other, "PHOTO.txt")))) return t.skip("the temp volume minds the case");
  assert.equal((await run("move", [{ rootSlug: "family", path: "/Photo.txt" }], { rootSlug: "other", path: "/" })).status, "failed");
  assert.equal(await read(path.join(other, "photo.txt")), "already there");
  assert.equal(await read(path.join(family, "Photo.txt")), "arriving");
});

test("a folder can't go into itself through a location that is another's folder mounted again", async (t) => {
  const { run, paths, dataDir } = await harness(t, ["data", "photos"]);
  const inner = path.join(dataDir, "data", "photos");
  await mkdir(path.join(inner, "Albums"), { recursive: true });
  await mkdir(path.join(dataDir, "photos", "Albums"));
  // The second mount is told apart from the folder it shows only by its path: on disk it is the same folder.
  const mount = path.join(dataDir, "photos");
  const real = await fsp.realpath(mount);
  const statOf = fsp.stat;
  fsp.stat = async (target, options) => (path.resolve(String(target)) === mount || path.resolve(String(target)) === real ? statOf(inner, options) : statOf(target, options));

  // Refused before it is queued, and again before it runs.
  await assert.rejects(run("copy", [{ rootSlug: "data", path: "/photos" }], { rootSlug: "photos", path: "/Albums" }), { code: "TARGET_INSIDE_SOURCE" });
  assert.deepEqual(await readdir(path.join(dataDir, "photos", "Albums")), []);
  assert.equal(await paths.overlap(await paths.resolveExisting("data", "/photos"), await paths.resolveExisting("photos", "/Albums")), true);
  assert.equal(await paths.overlap(await paths.resolveExisting("data", "/photos/Albums"), await paths.resolveExisting("photos", "/")), true);
});

test("two locations on one server overlap where their folders do", async (t) => {
  const { roots, paths } = await harness(t);
  const remote = (name, type, base, params) => roots.createRemote({ name, readonly: false, config: { type, base, params } });
  const at = (root, logicalPath) => ({ root, logicalPath, absolutePath: "" });
  const nas = remote("NAS", "smb", "", { host: "NAS.local" });
  const photos = remote("Photos", "smb", "photos", { host: "nas.local", port: "445", user: "someone" });
  const other = remote("Other", "smb", "photos", { host: "other.local" });

  // A mirror from a share's folder into the whole server's copy of that share would empty the share.
  assert.equal(await paths.overlap(at(photos, "/sub"), at(nas, "/Photos")), true);
  assert.equal(await paths.overlap(at(nas, "/photos/sub/deeper"), at(photos, "/")), true);
  assert.equal(paths.holds(at(nas, "/photos"), at(photos, "/sub")), true);
  assert.equal(await paths.overlap(at(photos, "/sub"), at(nas, "/music")), false);
  assert.equal(await paths.overlap(at(photos, "/sub"), at(other, "/sub")), false);

  // SFTP and FTP paths without a leading slash start from the account's own folder.
  const home = remote("Home", "sftp", "files", { host: "box", user: "ann" });
  const homeAgain = remote("Home again", "sftp", "", { host: "box", port: "22", user: "ann" });
  const bob = remote("Bob", "sftp", "files", { host: "box", user: "bob" });
  assert.equal(await paths.overlap(at(home, "/"), at(homeAgain, "/files/a")), true);
  assert.equal(await paths.overlap(at(home, "/"), at(bob, "/")), false);

  const dav = remote("Dav", "webdav", "", { url: "https://Cloud.example.com/dav/" });
  const davFolder = remote("Dav folder", "webdav", "team", { url: "https://cloud.example.com/dav" });
  assert.equal(await paths.overlap(at(dav, "/team/x"), at(davFolder, "/")), true);
});

test("an archive or an extracted file that finds its name taken leaves the file there alone", async (t) => {
  const { run, family } = await harness(t);
  await mkdir(path.join(family, "pack"));
  await writeFile(path.join(family, "pack", "README.txt"), "from zip");
  assert.equal((await run("compress", [{ rootSlug: "family", path: "/pack/README.txt" }], { rootSlug: "family", path: "/a.zip" })).status, "done");

  takenMeanwhile(t, path.join(family, "Archive.zip"), "precious archive");
  const compressed = await run("compress", [{ rootSlug: "family", path: "/pack/README.txt" }], { rootSlug: "family", path: "/Archive.zip" });
  assert.equal(compressed.status, "failed");
  assert.equal(await read(path.join(family, "Archive.zip")), "precious archive");

  await mkdir(path.join(family, "dest"));
  takenMeanwhile(t, path.join(family, "dest", "README.txt"), "precious readme");
  const extracted = await run("extract", [{ rootSlug: "family", path: "/a.zip" }], { rootSlug: "family", path: "/dest" });
  assert.equal(extracted.status, "failed");
  assert.match(extracted.error_message, /already exists/);
  assert.equal(await read(path.join(family, "dest", "README.txt")), "precious readme");
});

test("a merge never puts a file in place of a folder, or a folder in place of a file", async (t) => {
  const { run, family, other } = await harness(t);
  await mkdir(path.join(family, "A", "notes"), { recursive: true });
  await writeFile(path.join(family, "A", "photos"), "a file");
  await writeFile(path.join(family, "A", "notes", "n.txt"), "note");
  await mkdir(path.join(other, "A", "photos"), { recursive: true });
  await writeFile(path.join(other, "A", "photos", "0.jpg"), "img");
  await writeFile(path.join(other, "A", "notes"), "a notes file");

  for (const type of ["copy", "move"]) {
    assert.equal((await run(type, [{ rootSlug: "family", path: "/A" }], { rootSlug: "other", path: "/" }, { A: "merge_replace" })).status, "done");
    assert.equal(await read(path.join(other, "A", "photos", "0.jpg")), "img");
    assert.equal(await read(path.join(other, "A", "notes")), "a notes file");
  }
  assert.deepEqual((await readdir(path.join(other, "A"))).sort(), ["notes", "notes 2", "notes 3", "photos", "photos 2", "photos 3"]);
});

test("an upload is out of sight until it has arrived, and never takes the place of what took its name meanwhile", async (t) => {
  const { fsService, actor, family } = await harness(t);
  const stream = new PassThrough();
  const upload = fsService.upload(actor, "family", "/", "clip.mov", stream);
  stream.write("half");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual((await fsService.list(actor, "family", "/")).items, []);
  assert.equal(await exists(path.join(family, "clip.mov")), false);
  stream.end(" and the rest");
  await upload;
  assert.equal(await read(path.join(family, "clip.mov")), "half and the rest");

  const late = new PassThrough();
  const racing = fsService.upload(actor, "family", "/", "late.txt", late);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await writeFile(path.join(family, "late.txt"), "got here first");
  late.end("arrived late");
  await assert.rejects(racing, { code: "TARGET_EXISTS" });
  assert.equal(await read(path.join(family, "late.txt")), "got here first");
  assert.deepEqual((await readdir(family)).sort(), ["clip.mov", "late.txt"]);
});

test("a watched folder's conversion leaves a source that changed while it was read", async (t) => {
  const { tasks, actor, family, other } = await harness(t);
  await mkdir(path.join(family, "in"));
  const source = path.join(family, "in", "notes.txt");
  await writeFile(source, "first part");
  const settled = new Date(Date.now() - 60_000);
  await fsp.utimes(source, settled, settled);
  // More of it arrives while it is being brought across.
  const utimes = fsp.utimes;
  fsp.utimes = async (target, ...rest) => {
    if (path.basename(String(target)).startsWith(".kago-convert-")) await fsp.appendFile(source, " and more");
    return utimes(target, ...rest);
  };

  const job = { id: "job_test", input: { rootSlug: "family", path: "/in" }, options: convertJobOptionsSchema.parse({ after: "delete", copyOthers: true }) };
  const created = await tasks.createConvert(actor, { sources: [{ rootSlug: "family", path: "/in" }], destination: { rootSlug: "other", path: "/" }, spec: convertSpecSchema.parse({ format: "mp4" }) }, job);
  await tasks.runTask(tasks.queue.claimNext("media"), actor);
  assert.equal(tasks.queue.get(created.id).status, "failed");
  assert.equal(await read(source), "first part and more");
});

test("nothing may be given a name Kago keeps for its own", async (t) => {
  const { fsService, actor, family } = await harness(t);
  await writeFile(path.join(family, "a.txt"), "a");
  const refused = { code: "INVALID_FILENAME" };
  await assert.rejects(fsService.mkdir(actor, "family", "/", ".kago-replace-1-x"), refused);
  await assert.rejects(fsService.upload(actor, "family", "/", ".kago-convert-x", PassThrough.from(["x"])), refused);
  await assert.rejects(fsService.rename(actor, "family", "/a.txt", ".kago-upload-x"), refused);
  assert.deepEqual(await readdir(family), ["a.txt"]);
});

test("files copied side by side are each recorded as they land, and a failure among them leaves nothing half made", async (t) => {
  const { db, run, family, other } = await harness(t);
  const names = Array.from({ length: 20 }, (_, index) => `${index}.txt`);
  for (const name of names) await writeFile(path.join(family, name), name);
  const copyFile = fsp.copyFile;
  fsp.copyFile = async (from, ...rest) => {
    if (String(from).endsWith("/12.txt")) throw fail("EIO");
    return copyFile(from, ...rest);
  };
  const task = await run("copy", names.map((name) => ({ rootSlug: "family", path: `/${name}` })), { rootSlug: "other", path: "/" });
  assert.equal(task.status, "failed");
  const landed = (await readdir(other)).sort();
  assert.equal(landed.includes("12.txt"), false);
  assert.ok(landed.length > 0 && landed.every((name) => names.includes(name)), "only whole files, under their own names");
  const recorded = db.prepare("SELECT path FROM audit_logs WHERE action = 'copy'").all().map((row) => row.path.slice(1)).sort();
  assert.deepEqual(recorded, landed);
});

test("a renamed folder takes along the favorites inside it, and none of a folder whose name only begins alike", async (t) => {
  const { fsService, actor, db, roots, family } = await harness(t);
  const places = ["/trip", "/trip/day 1", "/trip!", "/trip-old", "/trip0", "/trip.d"];
  const rootId = roots.getBySlug("family").id;
  for (const place of places) {
    await mkdir(path.join(family, place), { recursive: true });
    db.prepare("INSERT INTO favorites (user_id, root_id, path, created_at) VALUES (?, ?, ?, 1)").run(actor.id, rootId, place);
  }
  await fsService.rename(actor, "family", "/trip", "journey");
  const kept = db.prepare("SELECT path FROM favorites ORDER BY path").all().map((row) => row.path);
  assert.deepEqual(kept, ["/journey", "/journey/day 1", "/trip!", "/trip-old", "/trip.d", "/trip0"].sort());
});

test("a new name is refused when what is there only reads the same", async (t) => {
  const { fsService, actor, family } = await harness(t);
  // The Kelvin sign becomes a plain K once normalised.
  await mkdir(path.join(family, "\u212Aeep"));
  await assert.rejects(fsService.mkdir(actor, "family", "/", "Keep"), { code: "TARGET_EXISTS" });
  await writeFile(path.join(family, "plain.txt"), "there");
  await assert.rejects(fsService.mkdir(actor, "family", "/", "plain.txt"), { code: "TARGET_EXISTS" });
});

test("files that are hard links of one another are renamed together", async (t) => {
  const h = await harness(t);
  await writeFile(path.join(h.family, "a.txt"), "shared");
  await fsp.link(path.join(h.family, "a.txt"), path.join(h.family, "b.txt"));
  await writeFile(path.join(h.family, "c.txt"), "c");

  // The two links trade names with a file of its own, so each has to wait for another to give its name up.
  await h.fsService.renameMany(h.actor, "family", [{ path: "/a.txt", name: "b.txt" }, { path: "/b.txt", name: "c.txt" }, { path: "/c.txt", name: "a.txt" }]);
  assert.deepEqual((await readdir(h.family)).sort(), ["a.txt", "b.txt", "c.txt"]);
  assert.deepEqual(await Promise.all(["a.txt", "b.txt", "c.txt"].map((name) => read(path.join(h.family, name)))), ["c", "shared", "shared"]);

  await h.fsService.renameMany(h.actor, "family", [{ path: "/b.txt", name: "1.txt" }, { path: "/c.txt", name: "2.txt" }]);
  assert.deepEqual((await readdir(h.family)).sort(), ["1.txt", "2.txt", "a.txt"]);

  // A link that is staying keeps its name.
  await assert.rejects(h.fsService.renameMany(h.actor, "family", [{ path: "/1.txt", name: "2.txt" }]), { code: "TARGET_EXISTS" });
  // One entry named twice is still refused.
  await assert.rejects(h.fsService.renameMany(h.actor, "family", [{ path: "/1.txt", name: "3.txt" }, { path: "/1.txt", name: "4.txt" }]), { code: "INVALID_PATH" });
  assert.deepEqual((await readdir(h.family)).sort(), ["1.txt", "2.txt", "a.txt"]);
});

test("files whose inode numbers are too large to tell apart as numbers are renamed together", async (t) => {
  const h = await harness(t);
  for (const name of ["a.txt", "b.txt", "c.txt"]) await writeFile(path.join(h.family, name), name);
  numberFilesLarge();

  await h.fsService.renameMany(h.actor, "family", [{ path: "/a.txt", name: "b.txt" }, { path: "/b.txt", name: "a.txt" }, { path: "/c.txt", name: "1.txt" }]);
  assert.deepEqual((await readdir(h.family)).sort(), ["1.txt", "a.txt", "b.txt"]);
  assert.deepEqual(await Promise.all(["1.txt", "a.txt", "b.txt"].map((name) => read(path.join(h.family, name)))), ["c.txt", "b.txt", "a.txt"]);
});

test("a batch may change only the case of names, and hand one on under another case", async (t) => {
  const h = await harness(t);
  for (const name of ["a.txt", "b.txt", "stra\u00dfe.txt", "kept.txt"]) await writeFile(path.join(h.family, name), name);
  await h.fsService.renameMany(h.actor, "family", [{ path: "/a.txt", name: "B.txt" }, { path: "/b.txt", name: "A.txt" }, { path: "/stra\u00dfe.txt", name: "STRASSE.txt" }]);
  assert.deepEqual((await readdir(h.family)).sort(), ["A.txt", "B.txt", "STRASSE.txt", "kept.txt"]);
  assert.equal(await read(path.join(h.family, "A.txt")), "b.txt");
  assert.equal(await read(path.join(h.family, "B.txt")), "a.txt");

  // The capital of ß is a letter of its own, which upper case alone would not bring together with it.
  await writeFile(path.join(h.family, "GRO\u1e9e.txt"), "gross");
  await h.fsService.renameMany(h.actor, "family", [{ path: "/GRO\u1e9e.txt", name: "gro\u00df.txt" }]);
  assert.ok((await readdir(h.family)).includes("gro\u00df.txt"));

  // Only a volume that ignores case takes these for names already in use.
  if (!(await exists(path.join(h.family, "KEPT.txt")))) return;
  await assert.rejects(h.fsService.renameMany(h.actor, "family", [{ path: "/A.txt", name: "KEPT.txt" }]), { code: "TARGET_EXISTS" });
  await assert.rejects(h.fsService.renameMany(h.actor, "family", [{ path: "/A.txt", name: "1.txt" }, { path: "/a.txt", name: "2.txt" }]), { code: "INVALID_PATH" });
  assert.equal(await read(path.join(h.family, "kept.txt")), "kept.txt");
});

test("a rename never takes the place of a file that only seems to be the one renamed", async (t) => {
  const h = await harness(t);
  const at = (name) => path.join(h.family, name);
  for (const name of ["a.txt", "Taken.txt"]) await writeFile(at(name), name);
  await fsp.link(at("a.txt"), at("link.txt"));
  // Renaming a file onto a hard link of it does nothing, and says it went well.
  await assert.rejects(renameFree(at("a.txt"), at("link.txt")), { code: "TARGET_EXISTS" });

  numberFilesLarge();
  await assert.rejects(renameFree(at("a.txt"), at("Taken.txt")), { code: "TARGET_EXISTS" });
  // On a volume that ignores case the name is taken; on any other it is free.
  if (await exists(at("taken.txt"))) await assert.rejects(h.fsService.rename(h.actor, "family", "/a.txt", "taken.txt"), { code: "TARGET_EXISTS" });
  assert.equal(await read(at("Taken.txt")), "Taken.txt");
  assert.equal((await h.fsService.rename(h.actor, "family", "/a.txt", "A.txt")).path, "/A.txt");
});

test("folders whose inode numbers are too large to tell apart as numbers do not hold one another", async (t) => {
  const h = await harness(t);
  await mkdir(path.join(h.family, "inner"));
  numberFilesLarge();
  assert.equal(await liesWithin(h.other, h.family), false);
  assert.equal(await liesWithin(path.join(h.family, "inner"), h.family), true);
});

test("a hard link of a file in another folder is not the file itself", async (t) => {
  const h = await harness(t);
  await writeFile(path.join(h.family, "a.txt"), "shared");
  await fsp.link(path.join(h.family, "a.txt"), path.join(h.other, "a.txt"));
  const sources = [{ rootSlug: "family", path: "/a.txt" }];
  const same = async (rootSlug) => (await h.tasks.transferConflicts(h.actor, { sources, destination: { rootSlug, path: "/" } })).conflicts.map((conflict) => conflict.same);
  assert.deepEqual([await same("other"), await same("family")], [[false], [true]]);

  const task = await h.run("move", sources, { rootSlug: "other", path: "/" }, { "a.txt": "replace" });
  assert.equal(task.status, "done", task.error_message);
  assert.deepEqual([await readdir(h.family), await readdir(h.other)], [[], ["a.txt"]]);
  assert.equal(await read(path.join(h.other, "a.txt")), "shared");
});
