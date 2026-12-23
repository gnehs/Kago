// A remote that does not mind the case of a name, as SMB, OneDrive and most NAS boxes do not: what Kago takes for a
// free name can be someone's file there. `rclone serve` stands in for one, so this needs no server of anyone's.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startServer, waitTask } from "./helpers.mjs";

const skip = spawnSync("rclone", ["version"]).status === 0 ? false : "rclone is not installed";

/** Serves what `source` names over WebDAV and resolves to its address. */
async function serve(t, source, ...flags) {
  const child = spawn("rclone", ["serve", "webdav", source, "--addr", "127.0.0.1:0", "--dir-cache-time", "0s", ...flags], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let said = "";
  return new Promise((resolve, reject) => {
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      said += chunk;
      const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(said)?.[0];
      if (url) resolve(url);
    });
    child.once("close", () => reject(new Error(`rclone serve ended: ${said}`)));
  });
}

async function setUp(t, { ignoresCase }) {
  const baseDir = await mkdtemp(path.join(tmpdir(), "kago-remote-case."));
  const fixture = { dataDir: path.join(baseDir, "data"), appDataDir: path.join(baseDir, "app-data") };
  const media = path.join(fixture.dataDir, "media");
  const far = path.join(baseDir, "far");
  for (const dir of [media, fixture.appDataDir, far]) await mkdir(dir, { recursive: true });
  // A disk of a Mac does not mind the case, so a remote that does is kept in memory.
  const url = await (ignoresCase ? serve(t, far, "--vfs-case-insensitive") : serve(t, ":memory:far", "--vfs-case-insensitive=false"));
  const { app, admin } = await startServer(fixture);
  t.after(async () => {
    await app.close();
    await rm(baseDir, { recursive: true, force: true });
  });
  const root = await admin.post("/api/roots/remote", { name: "Far", config: { type: "webdav", base: "", params: { url, vendor: "other" } } });
  assert.equal(root.statusCode, 200, JSON.stringify(root.json));
  const slug = root.json.slug;
  const near = (...names) => names.map((name) => ({ rootSlug: "media", path: `/${name}` }));
  return {
    admin, media, far, slug,
    conflicts: async (sources) => (await admin.post("/api/tasks/conflicts", { sources, destination: { rootSlug: slug, path: "/" } })).json.conflicts,
    near,
    carry: async (sources, conflicts, { type = "copy", destination = { rootSlug: slug, path: "/" } } = {}) => {
      const task = await admin.post("/api/tasks", { type, sources, destination, ...(conflicts ? { options: { conflicts } } : {}) });
      assert.equal(task.statusCode, 200, JSON.stringify(task.json));
      return waitTask(admin, task.json.id);
    },
    upload: (filename, content, query = "") => admin.multipart(`/api/fs/upload${query}`, { rootSlug: slug, path: "/", filename, content }),
    names: async (folder = "/") => (await admin.get(`/api/fs/list?rootSlug=${slug}&path=${encodeURIComponent(folder)}`)).json.items.map((item) => item.name).sort()
  };
}

test("a file is not put over one whose name differs only in case", { skip }, async (t) => {
  const at = await setUp(t, { ignoresCase: true });
  await writeFile(path.join(at.far, "report.txt"), "theirs");
  await writeFile(path.join(at.media, "Report.txt"), "mine");
  const [conflict] = await at.conflicts(at.near("Report.txt"));
  assert.equal(conflict?.name, "Report.txt", "whoever copies it is asked first");
  const refused = await at.carry(at.near("Report.txt"));
  assert.deepEqual([refused.status, refused.error_message], ["failed", "Target already exists"]);
  assert.equal(await readFile(path.join(at.far, "report.txt"), "utf8"), "theirs");

  assert.equal((await at.carry(at.near("Report.txt"), { "Report.txt": "keep" })).status, "done");
  assert.equal(await readFile(path.join(at.far, "report.txt"), "utf8"), "theirs");
  assert.equal(await readFile(path.join(at.far, "Report 2.txt"), "utf8"), "mine");
  assert.equal((await at.carry(at.near("Report.txt"), { "Report.txt": "replace" })).status, "done");
  // What replaces a file brings its own spelling of the name, and is all that is left of the two.
  assert.deepEqual((await readdir(at.far)).sort(), ["Report 2.txt", "Report.txt"]);
  assert.equal(await readFile(path.join(at.far, "Report.txt"), "utf8"), "mine");
});

test("an upload is refused where its name is taken in another case", { skip }, async (t) => {
  const at = await setUp(t, { ignoresCase: true });
  await writeFile(path.join(at.far, "notes.txt"), "theirs");
  const upload = await at.upload("Notes.txt", "mine");
  assert.deepEqual([upload.statusCode, upload.json.code], [409, "TARGET_EXISTS"]);
  assert.equal(await readFile(path.join(at.far, "notes.txt"), "utf8"), "theirs");
  assert.deepEqual(await readdir(at.far), ["notes.txt"]);
});

test("cancelling the copy of a folder leaves one there under another case alone", { skip }, async (t) => {
  const at = await setUp(t, { ignoresCase: true });
  await mkdir(path.join(at.far, "photos"));
  await writeFile(path.join(at.far, "photos", "old.jpg"), "the only copy");
  await mkdir(path.join(at.media, "Photos"));
  for (let index = 0; index < 40; index += 1) await writeFile(path.join(at.media, "Photos", `${index}.bin`), Buffer.alloc(8 * 1024 * 1024, index));
  const created = await at.admin.post("/api/tasks", { type: "copy", sources: at.near("Photos"), destination: { rootSlug: at.slug, path: "/" } });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const task = (await at.admin.get(`/api/tasks/${created.json.id}`)).json;
    if (task.processed_bytes > 0 || !["queued", "running"].includes(task.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await at.admin.post(`/api/tasks/${created.json.id}/cancel`);
  await waitTask(at.admin, created.json.id);
  assert.equal(await readFile(path.join(at.far, "photos", "old.jpg"), "utf8"), "the only copy");
});

test("two files that differ only in case do not become one", { skip }, async (t) => {
  const at = await setUp(t, { ignoresCase: true });
  for (const [folder, name] of [["a", "Same.txt"], ["b", "same.txt"]]) {
    await mkdir(path.join(at.media, folder));
    await writeFile(path.join(at.media, folder, name), folder);
  }
  const task = await at.carry(at.near("a/Same.txt", "b/same.txt"), undefined, { type: "move" });
  assert.equal(task.status, "failed");
  assert.equal(await readFile(path.join(at.far, "Same.txt"), "utf8"), "a");
  assert.equal(await readFile(path.join(at.media, "b", "same.txt"), "utf8"), "b", "the one that had no room stays where it was");
});

test("merging a folder goes by the names the remote takes for one", { skip }, async (t) => {
  const at = await setUp(t, { ignoresCase: true });
  await mkdir(path.join(at.far, "docs", "sub"), { recursive: true });
  await writeFile(path.join(at.far, "docs", "sub", "readme.md"), "theirs");
  await mkdir(path.join(at.media, "Docs", "sub"), { recursive: true });
  await writeFile(path.join(at.media, "Docs", "sub", "README.md"), "mine");
  await writeFile(path.join(at.media, "Docs", "new.md"), "new");
  const read = (...names) => readFile(path.join(at.far, "docs", ...names), "utf8");
  assert.equal((await at.carry(at.near("Docs"), { Docs: "merge_skip" })).status, "done");
  assert.deepEqual([await read("sub", "readme.md"), await read("new.md")], ["theirs", "new"]);
  assert.equal((await at.carry(at.near("Docs"), { Docs: "merge_keep" })).status, "done");
  assert.deepEqual([await read("sub", "readme.md"), await read("sub", "README 2.md")], ["theirs", "mine"]);
  assert.equal((await at.carry(at.near("Docs"), { Docs: "merge_replace" })).status, "done");
  assert.equal(await read("sub", "readme.md"), "mine");
  // Neither the folder's name nor what lies right in it has a letter to tell by.
  await mkdir(path.join(at.far, "2024", "01"), { recursive: true });
  await writeFile(path.join(at.far, "2024", "01", "a.jpg"), "theirs");
  await mkdir(path.join(at.media, "2024", "01"), { recursive: true });
  await writeFile(path.join(at.media, "2024", "01", "A.jpg"), "mine");
  assert.equal((await at.carry(at.near("2024"), { 2024: "merge_skip" })).status, "done");
  assert.equal(await readFile(path.join(at.far, "2024", "01", "a.jpg"), "utf8"), "theirs");
});

test("a remote that tells cases apart keeps both", { skip }, async (t) => {
  const at = await setUp(t, { ignoresCase: false });
  assert.equal((await at.upload("report.txt", "theirs")).statusCode, 200);
  assert.equal((await at.admin.post("/api/fs/mkdir", { rootSlug: at.slug, path: "/", name: "photos" })).statusCode, 200);
  assert.equal((await at.admin.multipart("/api/fs/upload", { rootSlug: at.slug, path: "/photos", filename: "old.txt", content: "theirs" })).statusCode, 200);
  await writeFile(path.join(at.media, "Report.txt"), "mine");
  await mkdir(path.join(at.media, "Photos"));
  await writeFile(path.join(at.media, "Photos", "New.txt"), "mine");
  assert.deepEqual(await at.conflicts(at.near("Report.txt", "Photos")), []);
  const task = await at.carry(at.near("Report.txt", "Photos"));
  assert.equal(task.status, "done", task.error_message);
  assert.deepEqual(await at.names(), ["Photos", "Report.txt", "photos", "report.txt"]);
  assert.deepEqual(await at.names("/Photos"), ["New.txt"]);
  // A folder merged into tells them apart as well.
  await mkdir(path.join(at.media, "in", "Photos"), { recursive: true });
  await writeFile(path.join(at.media, "in", "Photos", "NEW.txt"), "other");
  assert.equal((await at.carry(at.near("in/Photos"), { Photos: "merge_skip" })).status, "done");
  assert.deepEqual(await at.names("/Photos"), ["NEW.txt", "New.txt"]);
});
