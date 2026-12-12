import assert from "node:assert/strict";
import test from "node:test";
import { controlsShown } from "../src/controls.ts";

test("the controls stay up while paused, and fade once the video plays and the pointer rests", () => {
  assert.equal(controlsShown({ playing: false, active: false, dragging: false }), true);
  assert.equal(controlsShown({ playing: true, active: false, dragging: false }), false);
  assert.equal(controlsShown({ playing: true, active: true, dragging: false }), true);
  assert.equal(controlsShown({ playing: true, active: false, dragging: true }), true);
});
