import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import AdmZip from "adm-zip";

const PICTURE = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(20_000)]);

async function thumbnail(archive) {
  const dir = await mkdtemp(path.join(tmpdir(), "kago-embedded-thumb."));
  const source = path.join(dir, "document.docx");
  const target = path.join(dir, "picture");
  await writeFile(source, archive);
  const worker = new Worker(new URL("../dist/workers/thumbnail-worker.js", import.meta.url));
  try {
    const result = await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.postMessage({ id: 1, kind: "embedded", source, target, edge: 256 });
    });
    return { ok: result.ok, picture: result.ok ? await readFile(target) : null };
  } finally {
    await worker.terminate();
    await rm(dir, { recursive: true, force: true });
  }
}

function document(entries) {
  const zip = new AdmZip();
  zip.addFile("[Content_Types].xml", Buffer.from("<Types/>"));
  for (const [name, data] of Object.entries(entries)) zip.addFile(name, data);
  return zip.toBuffer();
}

/** Rewrites the size the central directory gives `name` once unpacked. */
function claimSize(archive, name, size) {
  const central = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  for (let offset = archive.indexOf(central); offset >= 0; offset = archive.indexOf(central, offset + 4)) {
    const length = archive.readUInt16LE(offset + 28);
    if (archive.toString("utf8", offset + 46, offset + 46 + length) !== name) continue;
    archive.writeUInt32LE(size, offset + 24);
    return archive;
  }
  throw new Error(`${name} is not in the archive`);
}

test("the preview picture a document keeps is the thumbnail, byte for byte", async () => {
  const result = await thumbnail(document({ "word/document.xml": Buffer.from("<w:document/>"), "docProps/thumbnail.jpeg": PICTURE }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.picture, PICTURE);
});

test("of several preview pictures, the first one looked for is taken", async () => {
  const other = Buffer.concat([PICTURE, Buffer.from("other")]);
  const result = await thumbnail(document({ "preview.jpg": other, "Thumbnails/thumbnail.png": PICTURE }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.picture, PICTURE);
});

test("a document with no preview picture, or that is no zip at all, has no thumbnail", async () => {
  assert.equal((await thumbnail(document({ "word/document.xml": Buffer.from("<w:document/>") }))).ok, false);
  assert.equal((await thumbnail(Buffer.from("not a zip at all"))).ok, false);
});

test("a preview picture that says it unpacks past 32 MiB is not unpacked", async () => {
  const archive = claimSize(document({ "docProps/thumbnail.jpeg": PICTURE }), "docProps/thumbnail.jpeg", 33 * 1024 * 1024);
  assert.equal((await thumbnail(archive)).ok, false);
});

test("a preview picture that unpacks to more than it says is given up on", async () => {
  const archive = claimSize(document({ "docProps/thumbnail.jpeg": Buffer.alloc(1024 * 1024) }), "docProps/thumbnail.jpeg", 1000);
  assert.equal((await thumbnail(archive)).ok, false);
});
