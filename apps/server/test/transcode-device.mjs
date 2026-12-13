import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { candidatesFor, parseDeviceChoice, readDeviceChoice, writeDeviceChoice } from "../src/lib/hw-accel.ts";

const NODES = ["/dev/dri/renderD128", "/dev/dri/renderD129"];
const kinds = (candidates) => candidates.map((candidate) => (candidate.node ? `${candidate.kind}:${candidate.node}` : candidate.kind));

test("auto follows TRANSCODE_HWACCEL and tries every device in order", () => {
  assert.deepEqual(kinds(candidatesFor("auto", NODES, "auto")), ["nvenc", `vaapi:${NODES[0]}`, `vaapi:${NODES[1]}`, "videotoolbox"]);
  assert.deepEqual(kinds(candidatesFor("auto", NODES, "VAAPI")), [`vaapi:${NODES[0]}`, `vaapi:${NODES[1]}`]);
  assert.deepEqual(kinds(candidatesFor("auto", NODES, "nvenc")), ["nvenc"]);
  assert.deepEqual(candidatesFor("auto", NODES, "none"), []);
  assert.deepEqual(candidatesFor("auto", NODES, "software"), []);
});

test("a chosen device overrides the environment", () => {
  assert.deepEqual(candidatesFor("software", NODES, "auto"), []);
  assert.deepEqual(kinds(candidatesFor("nvenc", NODES, "none")), ["nvenc"]);
  assert.deepEqual(kinds(candidatesFor("videotoolbox", NODES, "vaapi")), ["videotoolbox"]);
  assert.deepEqual(kinds(candidatesFor("vaapi:/dev/dri/renderD129", NODES, "nvenc")), ["vaapi:/dev/dri/renderD129"]);
});

test("a stored value that is not a device is automatic", () => {
  assert.equal(parseDeviceChoice({ device: "software" }), "software");
  assert.equal(parseDeviceChoice({ device: "vaapi:/dev/dri/renderD128" }), "vaapi:/dev/dri/renderD128");
  for (const garbage of [null, undefined, "nvenc", 4, [], {}, { device: "cuda" }, { device: "vaapi:" }, { device: "vaapi:relative" }, { device: 3 }]) {
    assert.equal(parseDeviceChoice(garbage), "auto");
  }
});

test("the choice is kept in app_settings and read back", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
  assert.equal(readDeviceChoice(db), "auto");
  writeDeviceChoice(db, "vaapi:/dev/dri/renderD129");
  assert.equal(readDeviceChoice(db), "vaapi:/dev/dri/renderD129");
  writeDeviceChoice(db, "software");
  assert.equal(readDeviceChoice(db), "software");
  db.prepare("UPDATE app_settings SET value_json = ? WHERE key = 'transcode_device'").run("{not json");
  assert.equal(readDeviceChoice(db), "auto");
});
