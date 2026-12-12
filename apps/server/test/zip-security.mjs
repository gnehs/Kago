import assert from "node:assert/strict";
import fsp, { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { crc32 } from "node:zlib";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import AdmZip from "adm-zip";
import { client, startServer, waitTask } from "./helpers.mjs";

test("extract rejects a small stored archive with a forged huge size without writing it", async () => {
  const fixture = await createFixture("kago-zip-bomb.");
  const archivePath = path.join(fixture.dataDir, "photos", "public", "forged.zip");
  await writeFile(archivePath, storedZip("payload.bin", "x", 1_774_000_000));
  const { app, admin } = await startServer(fixture);

  try {

    const created = await admin.post("/api/tasks", {
      type: "extract",
      sources: [{ rootSlug: "photos", path: "/public/forged.zip" }],
      destination: { rootSlug: "photos", path: "/public" }
    });
    assert.equal(created.statusCode, 200);
    const task = await waitTask(admin, created.json.id);
    assert.equal(task.status, "failed");
    assert.equal((await readdir(path.join(fixture.dataDir, "photos", "public"))).includes("payload.bin"), false);
  } finally {
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

test("extract refuses an archive that would plant one of Kago's own names, in any case", async () => {
  const fixture = await createFixture("kago-zip-reserved.");
  const { app, admin } = await startServer(fixture);

  try {
    for (const [index, planted] of [".kago-replace-x/old/notes.txt", "inner/.KAGO-Upload-x"].entries()) {
      const archive = new AdmZip();
      archive.addFile("ok.txt", Buffer.from("ok"));
      archive.addFile(planted, Buffer.from("planted"));
      await writeFile(path.join(fixture.dataDir, "photos", "public", `planted-${index}.zip`), archive.toBuffer());
      const created = await admin.post("/api/tasks", { type: "extract", sources: [{ rootSlug: "photos", path: `/public/planted-${index}.zip` }], destination: { rootSlug: "photos", path: "/public" } });
      assert.equal(created.statusCode, 200);
      assert.equal((await waitTask(admin, created.json.id)).status, "failed", planted);
      const left = await readdir(path.join(fixture.dataDir, "photos", "public"));
      assert.deepEqual(left.filter((name) => !name.endsWith(".zip")), [], `nothing of ${planted} was written`);
    }
  } finally {
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

test("background ZIPs leave symlinks out and stop serving an artifact once its location is taken away", async () => {
  const fixture = await createFixture("kago-zip-acl.");
  const publicDir = path.join(fixture.dataDir, "photos", "public");
  await mkdir(path.join(publicDir, "inner"), { recursive: true });
  await writeFile(path.join(publicDir, "visible.txt"), "visible canary");
  await writeFile(path.join(publicDir, "inner", "deep.txt"), "deep canary");
  await symlink(path.join(publicDir, "visible.txt"), path.join(publicDir, "visible-link.txt"));
  const { app, admin } = await startServer(fixture);

  try {
    const root = (await admin.get("/api/roots")).json.find((item) => item.slug === "photos");
    const user = await admin.post("/api/users", { email: "zip-user@example.test", password: "fake-user-password-123", displayName: "Zip User", role: "USER" });
    assert.equal(user.statusCode, 200);
    const grant = (level) => admin.put("/api/permissions", { principalType: "user", principalId: user.json.id, rootId: root.id, level });

    const member = client(app);
    assert.equal((await member.post("/api/auth/login", { email: "zip-user@example.test", password: "fake-user-password-123" })).statusCode, 200);
    const zip = () => member.get("/api/fs/download-zip?rootSlug=photos&path=/public", { accept: "*/*" });
    assert.equal((await zip()).statusCode, 403);

    assert.equal((await grant("view")).statusCode, 200);
    const archive = await zip();
    assert.equal(archive.statusCode, 200);
    const names = new AdmZip(archive.raw).getEntries().map((entry) => entry.entryName);
    assert.ok(names.includes("public/visible.txt"));
    assert.ok(names.includes("public/inner/deep.txt"));
    assert.equal(names.includes("public/visible-link.txt"), false);

    assert.equal((await grant(null)).statusCode, 200);
    assert.equal((await zip()).statusCode, 403);
  } finally {
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

test("a file swapped for a symlink after the walk looked at it is not followed out of the location", async () => {
  const fixture = await createFixture("kago-zip-swap.");
  const folder = path.join(fixture.dataDir, "photos", "public", "swap");
  const victim = path.join(folder, "victim.txt");
  const outside = path.join(fixture.baseDir, "outside.txt");
  await mkdir(folder);
  await writeFile(victim, "inside");
  await writeFile(outside, "OUTSIDE CANARY");
  const { app, admin } = await startServer(fixture);
  // The download is walked in this thread, so the swap can be put exactly between the walk's look at the file and its read.
  const lstat = fsp.lstat;
  let swapped = false;
  fsp.lstat = async (target, ...rest) => {
    const stat = await lstat(target, ...rest);
    // The server goes by the folder's real path, which on macOS is under /private.
    if (!swapped && String(target).endsWith(`${path.sep}swap${path.sep}victim.txt`)) {
      swapped = true;
      await rm(victim);
      await symlink(outside, victim);
    }
    return stat;
  };

  try {
    // The archive is already on its way when the swap is found, so it is cut off there.
    const archive = await admin.get("/api/fs/download-zip?rootSlug=photos&path=/public/swap", { accept: "*/*" }).catch((error) => ({ raw: Buffer.alloc(0), error }));
    assert.ok(swapped, "the walk looked at the file before reading it");
    // Stored, not deflated, so what was read would be in the bytes as it is.
    assert.equal(archive.raw.includes("OUTSIDE CANARY"), false);
    assert.equal(archive.error?.code, "LIGHT_ECONNRESET");
  } finally {
    fsp.lstat = lstat;
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

test("a file swapped for a symlink after it was looked at is not followed out of the location by a download or a preview", async () => {
  const fixture = await createFixture("kago-file-swap.");
  const victim = path.join(fixture.dataDir, "photos", "public", "victim.txt");
  const outside = path.join(fixture.baseDir, "outside.txt");
  await writeFile(outside, "OUTSIDE CANARY");
  const { app, admin } = await startServer(fixture);
  // The file is stat'ed before it is opened, so the swap can be put exactly between the two.
  const stat = fsp.stat;
  let armed = false;
  fsp.stat = async (target, ...rest) => {
    const found = await stat(target, ...rest);
    if (armed && String(target).endsWith(`${path.sep}public${path.sep}victim.txt`)) {
      armed = false;
      await rm(victim);
      await symlink(outside, victim);
    }
    return found;
  };
  const put = async () => {
    await rm(victim, { force: true });
    await writeFile(victim, "inside canary!");
  };

  try {
    for (const [url, headers] of [
      ["/api/fs/download?rootSlug=photos&path=/public/victim.txt"],
      ["/api/fs/preview?rootSlug=photos&path=/public/victim.txt"],
      ["/api/fs/preview?rootSlug=photos&path=/public/victim.txt", { range: "bytes=0-6" }]
    ]) {
      await put();
      armed = true;
      const response = await admin.get(url, { accept: "*/*", headers });
      assert.equal(armed, false, `the file was looked at before it was opened for ${url}`);
      assert.equal(response.raw.includes("OUTSIDE"), false, `${url} ${JSON.stringify(headers ?? {})} read through the symlink`);
      assert.equal(response.statusCode, 403);
      assert.equal(response.json?.code, "SYMLINK_FORBIDDEN");
    }
    await put();
    const ranged = await admin.get("/api/fs/preview?rootSlug=photos&path=/public/victim.txt", { accept: "*/*", headers: { range: "bytes=7-12" } });
    assert.equal(ranged.statusCode, 206);
    assert.equal(ranged.payload, "canary");
  } finally {
    fsp.stat = stat;
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

test("the top of a location is archived under the location's name, made one safe name", async () => {
  const fixture = await createFixture("kago-zip-top.");
  await writeFile(path.join(fixture.dataDir, "photos", "public", "a.txt"), "a");
  const { app, admin } = await startServer(fixture);
  const root = (await admin.get("/api/roots")).json.find((item) => item.slug === "photos");
  const zipOf = async (name) => {
    assert.equal((await admin.patch(`/api/roots/${root.id}`, { name })).statusCode, 200);
    const archive = await admin.get("/api/fs/download-zip?rootSlug=photos&path=/", { accept: "*/*" });
    assert.equal(archive.statusCode, 200);
    return { disposition: archive.headers["content-disposition"], names: new AdmZip(archive.raw).getEntries().map((entry) => entry.entryName).sort() };
  };

  try {
    const named = await zipOf("相簿");
    assert.match(named.disposition, new RegExp(`filename\\*=UTF-8''${encodeURIComponent("相簿")}\\.zip$`));
    assert.deepEqual(named.names, ["相簿/", "相簿/public/", "相簿/public/a.txt"]);
    assert.deepEqual((await zipOf("../up")).names, [".._up/", ".._up/public/", ".._up/public/a.txt"]);
    assert.deepEqual((await zipOf("..")).names, ["_/", "_/public/", "_/public/a.txt"]);
  } finally {
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

test("an archive lists its entries without being extracted, and a file that is not one says so", async () => {
  const fixture = await createFixture("kago-zip-list.");
  const publicDir = path.join(fixture.dataDir, "photos", "public");
  const archive = new AdmZip();
  archive.addFile("docs/", Buffer.alloc(0));
  archive.addFile("docs/readme.txt", Buffer.from("hello archive"));
  archive.addFile("deep/nested/note.md", Buffer.from("# note"));
  archive.addFile("top.bin", Buffer.alloc(2048, 7));
  await writeFile(path.join(publicDir, "bundle.zip"), archive.toBuffer());
  await writeFile(path.join(publicDir, "fake.zip"), "not a zip at all");
  const { app, admin } = await startServer(fixture);

  try {
    const listed = await admin.get("/api/fs/archive?rootSlug=photos&path=/public/bundle.zip");
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.json.truncated, false);
    const byPath = new Map(listed.json.entries.map((entry) => [entry.path, entry]));
    assert.deepEqual([...byPath.keys()].sort(), ["deep/nested/note.md", "docs", "docs/readme.txt", "top.bin"]);
    assert.equal(byPath.get("docs").folder, true);
    assert.equal(byPath.get("docs/readme.txt").size, "hello archive".length);
    assert.equal(byPath.get("top.bin").size, 2048);
    assert.ok(byPath.get("top.bin").packed < 2048);
    assert.equal(byPath.get("top.bin").locked, false);
    assert.equal(typeof byPath.get("top.bin").mtime, "number");
    assert.deepEqual((await readdir(publicDir)).sort(), ["bundle.zip", "fake.zip"]);

    await writeFile(path.join(publicDir, "mac.zip"), storedZip("相片/指南.md", "# guide"));
    const mac = await admin.get("/api/fs/archive?rootSlug=photos&path=/public/mac.zip");
    assert.deepEqual(mac.json.entries.map((entry) => entry.path), ["相片/指南.md"]);
    const extracted = await admin.post("/api/tasks", { type: "extract", sources: [{ rootSlug: "photos", path: "/public/mac.zip" }], destination: { rootSlug: "photos", path: "/public" } });
    assert.equal((await waitTask(admin, extracted.json.id)).status, "done");
    assert.deepEqual(await readdir(path.join(publicDir, "相片")), ["指南.md"]);

    const fake = await admin.get("/api/fs/archive?rootSlug=photos&path=/public/fake.zip");
    assert.equal(fake.statusCode, 400);
    assert.equal(fake.json.code, "INVALID_ZIP");
    assert.equal((await client(app).get("/api/fs/archive?rootSlug=photos&path=/public/bundle.zip")).statusCode, 401);
  } finally {
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

test("extract reads a backslash as the separator Windows tools write, and refuses names that climb out, are absolute, or hold NUL", async () => {
  const fixture = await createFixture("kago-zip-names.");
  const publicDir = path.join(fixture.dataDir, "photos", "public");
  await mkdir(path.join(publicDir, "into"));
  const { app, admin } = await startServer(fixture);
  let count = 0;
  const extract = async (name) => {
    const archive = `named-${(count += 1)}.zip`;
    await writeFile(path.join(publicDir, archive), storedZip(name, "x"));
    const created = await admin.post("/api/tasks", { type: "extract", sources: [{ rootSlug: "photos", path: `/public/${archive}` }], destination: { rootSlug: "photos", path: "/public/into" } });
    assert.equal(created.statusCode, 200);
    return waitTask(admin, created.json.id);
  };

  try {
    assert.equal((await extract("made\\on\\windows.txt")).status, "done");
    assert.deepEqual(await readdir(path.join(publicDir, "into", "made", "on")), ["windows.txt"]);
    for (const name of ["a\\..\\..\\escaped.txt", "../escaped.txt", "/escaped.txt", "C:\\escaped.txt", "nul\0escaped.txt"]) {
      const task = await extract(name);
      assert.equal(task.status, "failed", JSON.stringify(name));
      assert.equal(task.error_message, "Unsafe zip entry", JSON.stringify(name));
    }
    assert.deepEqual((await readdir(fixture.baseDir, { recursive: true })).filter((entry) => entry.includes("escaped")), [], "nothing was written anywhere");
  } finally {
    await app.close();
    await rm(fixture.baseDir, { recursive: true, force: true });
  }
});

/** One stored entry, with no flag saying its name is UTF-8, as macOS's zip writes it. */
function storedZip(fileName, content, declaredSize = content.length) {
  const name = Buffer.from(fileName);
  const data = Buffer.from(content);
  const checksum = crc32(data);
  const local = Buffer.alloc(30 + name.length + data.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(declaredSize, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);
  data.copy(local, 30 + name.length);

  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(declaredSize, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  name.copy(central, 46);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

async function createFixture(prefix) {
  const baseDir = await mkdtemp(path.join(tmpdir(), prefix));
  const dataDir = path.join(baseDir, "data");
  const appDataDir = path.join(baseDir, "app-data");
  await mkdir(path.join(dataDir, "photos", "public"), { recursive: true });
  await mkdir(appDataDir, { recursive: true });
  return { baseDir, dataDir, appDataDir };
}
