// What a server that is stopped or killed in the middle of its work leaves behind, tried on the real process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readdir, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const MB = 1024 * 1024;
const BIG = 1536 * MB;

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function setUp(t) {
  const baseDir = await mkdtemp(path.join(tmpdir(), "kago-restart."));
  const media = path.join(baseDir, "data", "media");
  await mkdir(path.join(media, "out"), { recursive: true });
  await mkdir(path.join(media, "album"));
  // Holes, so the source costs no room; the copy is written out in full, which takes a while.
  for (const file of [path.join(media, "big.bin"), path.join(media, "album", "big.bin")]) {
    await writeFile(file, "");
    await truncate(file, BIG);
  }
  await writeFile(path.join(media, "album", "a.txt"), "a");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let child = null;
  let cookie = "";
  const start = async () => {
    child = spawn(process.execPath, [path.join(import.meta.dirname, "../dist/main.js")], {
      stdio: "ignore",
      env: { ...process.env, PORT: String(port), DATA_DIR: path.join(baseDir, "data"), APP_DATA_DIR: path.join(baseDir, "app-data"), SESSION_SECRET: "kago-test-session-secret" }
    });
    child.ended = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (await fetch(`${url}/api/auth/me`).then(() => true, () => false)) return;
      await sleep(50);
    }
    throw new Error("the server did not start");
  };
  const stop = async (signal) => {
    const from = Date.now();
    child.kill(signal);
    return { ...(await child.ended), took: Date.now() - from };
  };
  t.after(async () => {
    child?.kill("SIGKILL");
    await child?.ended;
    await rm(baseDir, { recursive: true, force: true });
  });
  const call = async (method, where, body) => {
    const response = await fetch(url + where, { method, headers: { "x-kago-csrf": "1", ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
    if (response.headers.getSetCookie().length > 0) cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    return response.json();
  };
  const task = async (id) => call("GET", `/api/tasks/${id}`);
  await start();
  await call("POST", "/api/auth/setup", { email: "admin@example.test", password: "fake-admin-password-123", displayName: "Admin" });
  return {
    media, port, start, stop, call, task,
    cookie: () => cookie,
    out: () => readdir(path.join(media, "out")),
    /** Queues a task and resolves once it is under way and has written something. */
    begin: async (body) => {
      const created = await call("POST", "/api/tasks", body);
      assert.ok(created.id, JSON.stringify(created));
      for (let attempt = 0; attempt < 1000; attempt += 1) {
        const now = await task(created.id);
        assert.ok(["queued", "running"].includes(now.status), `the copy was over before it could be stopped: ${now.status}`);
        if (now.processed_bytes > 0) return created.id;
        await sleep(5);
      }
      throw new Error("the copy did not start");
    },
    finish: async (id) => {
      for (let attempt = 0; attempt < 1200; attempt += 1) {
        const now = await task(id);
        if (["done", "failed", "cancelled", "interrupted"].includes(now.status)) return now;
        await sleep(50);
      }
      throw new Error("the task did not finish");
    }
  };
}

const copy = (...names) => ({ type: "copy", sources: names.map((name) => ({ rootSlug: "media", path: `/${name}` })), destination: { rootSlug: "media", path: "/out" } });
const clear = async (read) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await read()).length === 0) return;
    await sleep(50);
  }
  assert.deepEqual(await read(), [], "what was left half made is gone");
};

for (const name of ["big.bin", "album"]) {
  test(`a server killed while it copies ${name} leaves nothing that looks finished, and a retry does it over`, async (t) => {
    const at = await setUp(t);
    const id = await at.begin(copy(name));
    await at.stop("SIGKILL");
    assert.deepEqual((await at.out()).filter((entry) => !entry.startsWith(".kago-")), []);
    await at.start();
    assert.equal((await at.task(id)).status, "interrupted");
    await clear(at.out);
    const again = await at.call("POST", `/api/tasks/${id}/retry`);
    assert.equal((await at.finish(again.id)).status, "done");
    assert.deepEqual(await at.out(), [name]);
    assert.equal((await stat(path.join(at.media, "out", name === "album" ? "album/big.bin" : name))).size, BIG);
  });
}

/** Starts an upload to /out that has more to come, and resolves once some of it is there. */
async function arriving(at, name) {
  const upload = request({ port: at.port, method: "POST", path: "/api/fs/upload", headers: { cookie: at.cookie(), "x-kago-csrf": "1", "content-type": "multipart/form-data; boundary=b" } });
  const status = new Promise((resolve, reject) => upload.on("response", (response) => resolve(response.resume().statusCode)).on("error", reject));
  const field = (key, value) => `--b\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`;
  upload.write(`${field("rootSlug", "media")}${field("path", "/out")}--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\nslow`);
  for (let attempt = 0; attempt < 100 && (await at.out()).length === 0; attempt += 1) await sleep(20);
  assert.equal((await at.out()).length, 1, "the upload has begun");
  return { status, finish: () => upload.end("\r\n--b--\r\n") };
}

test("a server asked to stop clears away what a task had half made, and the task can be tried again", async (t) => {
  const at = await setUp(t);
  const id = await at.begin(copy("album"));
  const { code, signal } = await at.stop("SIGTERM");
  assert.deepEqual([code, signal], [0, null]);
  assert.deepEqual(await at.out(), []);
  await at.start();
  assert.equal((await at.task(id)).status, "interrupted", "it did not fail");
});

test("a server asked to stop does not wait for an upload without end, and clears it away", async (t) => {
  const at = await setUp(t);
  const { status } = await arriving(at, "slow.txt");
  const cut = assert.rejects(status);
  const { code, signal, took } = await at.stop("SIGTERM");
  await cut;
  assert.deepEqual([code, signal], [0, null]);
  // Docker kills what has not ended after ten seconds.
  assert.ok(took < 9000, `took ${took} ms`);
  assert.deepEqual(await at.out(), []);
});

test("an archive cut short is not left under its name", async (t) => {
  const at = await setUp(t);
  const id = await at.begin({ type: "compress", sources: [{ rootSlug: "media", path: "/big.bin" }], destination: { rootSlug: "media", path: "/out/big.zip" }, options: { level: "store" } });
  await at.stop("SIGKILL");
  assert.deepEqual((await at.out()).filter((entry) => !entry.startsWith(".kago-")), []);
  await at.start();
  assert.equal((await at.task(id)).status, "interrupted");
  await clear(at.out);
});

test("an upload cut short is cleared away by the next one", async (t) => {
  const at = await setUp(t);
  for (const name of [".kago-upload-0f9a7c52-1111-4222-8333-444455556666", ".kago-copy-1700000000000-part_x"]) {
    const file = path.join(at.media, "out", name);
    await (await open(file, "w")).close();
    await utimes(file, new Date(0), new Date(0));
  }
  const form = new FormData();
  form.set("rootSlug", "media");
  form.set("path", "/out");
  form.set("file", new Blob(["hello"]), "new.txt");
  const response = await fetch(`http://127.0.0.1:${at.port}/api/fs/upload`, { method: "POST", headers: { cookie: at.cookie(), "x-kago-csrf": "1" }, body: form });
  assert.equal(response.status, 200, await response.text());
  assert.deepEqual(await at.out(), ["new.txt"]);
});

test("what is still arriving is left alone by a task that writes to the same folder", async (t) => {
  const at = await setUp(t);
  await writeFile(path.join(at.media, "small.txt"), "small");
  const upload = await arriving(at, "slow.txt");
  const task = await at.call("POST", "/api/tasks", copy("small.txt"));
  assert.equal((await at.finish(task.id)).status, "done");
  upload.finish();
  assert.equal(await upload.status, 200);
  assert.deepEqual((await at.out()).sort(), ["slow.txt", "small.txt"]);
});

test("a server with nothing to do stops at once, even with a client that has gone silent", async (t) => {
  const at = await setUp(t);
  const socket = connect(at.port, "127.0.0.1");
  socket.on("error", () => undefined);
  const answered = once(socket, "data");
  socket.write(["GET /ws HTTP/1.1", `Host: 127.0.0.1:${at.port}`, `Origin: http://127.0.0.1:${at.port}`, `Cookie: ${at.cookie()}`, "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "", ""].join("\r\n"));
  assert.match(String((await answered)[0]), /^HTTP\/1.1 101/);
  const { code, took } = await at.stop("SIGTERM");
  assert.equal(code, 0);
  assert.ok(took < 2500, `took ${took} ms`);
});
