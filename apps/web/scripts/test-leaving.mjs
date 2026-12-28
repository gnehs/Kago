import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leavingTest, leftTest } from '../src/stores/leaving.ts';

test('an item leaves with the folder it is in, and only from its own location', () => {
  const gone = leftTest([{ rootSlug: 'home', path: '/trip' }, { rootSlug: 'home', path: '/a/b.txt' }]);
  assert.deepEqual(
    ['/trip', '/trip/day 1/photo.jpg', '/a/b.txt', '/trip-old', '/a', '/a/b.txt.bak', '/'].map((path) => gone('home', path)),
    [true, true, true, false, false, false, false]
  );
  assert.equal(gone('work', '/trip'), false);
});

test('what every running task carries away is left out', () => {
  const leaving = leavingTest({ one: ['home\n/a'], two: ['home\n/b'] });
  assert.deepEqual(['/a', '/b/c', '/c'].map((path) => leaving('home', path)), [true, true, false]);
});
