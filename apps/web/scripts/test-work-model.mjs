import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseTask } from '../src/lib/taskModel.ts';
import { groupWork, workSummary } from '../src/lib/workModel.ts';

const rows = JSON.parse(readFileSync(new URL('./task-rows.json', import.meta.url), 'utf8'));
const task = (id, status, created_at = 1) => ({ ...parseTask(rows.find((item) => item.type === 'copy')), id, status, created_at, processed_bytes: 50, total_bytes: 100 });
const upload = (id, phase, loaded = 0, total = 100, endedAt) => ({ id, phase, loaded, total, endedAt });
const names = (list) => list.map((work) => (work.kind === 'task' ? work.task.id : `u${work.upload.id}`));
const half = () => 0.5;

test('uploads take their place among tasks by where they stand', () => {
  const tasks = [task('run', 'running'), task('wait', 'queued'), task('fail', 'failed'), task('ok', 'done'), task('pause', 'paused')];
  const uploads = [upload(1, 'uploading', 10), upload(2, 'queued'), upload(3, 'failed'), upload(4, 'done', 100, 100, 5), upload(5, 'reading'), upload(6, 'cancelled', 0, 100, 9)];
  const { pinned, queue, finished } = groupWork(tasks, uploads);
  assert.deepEqual(names(pinned), ['u1', 'u5', 'run', 'fail', 'u3']);
  assert.deepEqual(names(queue), ['wait', 'u2', 'pause']);
  assert.deepEqual(names(finished), ['u6', 'u4', 'ok']);
});

test('what is under way and what waits are counted apart, uploads among them', () => {
  const summary = workSummary([task('run', 'running'), task('wait', 'queued'), task('pause', 'paused'), task('ok', 'done')], [upload(1, 'uploading', 30), upload(2, 'queued'), upload(3, 'done', 100, 100, 1)], half);
  assert.deepEqual({ ...summary, progress: Number(summary.progress.toFixed(2)) }, { running: 2, waiting: 3, uploading: 2, progress: 0.4 });
});

test('an upload still being read counts as under way and as nothing done', () => {
  const summary = workSummary([], [upload(1, 'reading', 0, 0)], half);
  assert.deepEqual(summary, { running: 1, waiting: 0, uploading: 1, progress: 0 });
  assert.deepEqual(workSummary([], [], half), { running: 0, waiting: 0, uploading: 0, progress: 0 });
});
