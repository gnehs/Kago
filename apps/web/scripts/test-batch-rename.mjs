import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = new URL('../src/', import.meta.url);
// The app imports its own modules without an extension and through `@/`, as Vite resolves them; Node is told to do the same.
registerHooks({
  resolve(specifier, context, next) {
    const local = specifier.startsWith('@/') ? fileURLToPath(new URL(specifier.slice(2), src)) : specifier;
    try {
      return next(local, context);
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !(local.startsWith('.') || local.startsWith('/'))) throw error;
      return next(`${local}.ts`, context);
    }
  },
});
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en'] }, configurable: true });
const { makePart, planRename } = await import('../src/features/files/batchRename.ts');

const file = (path, patch = {}) => ({ kind: 'file', path, name: path.split('/').at(-1), type: '', size: 1, mtime: 0, ...patch });
const folder = (path) => file(path, { kind: 'folder' });
const pattern = (...parts) => parts.map(([type, options]) => makePart(type, options));
const plan = (items, parts, { info = new Map(), existing = items.map((item) => item.path), drawn = new Map() } = {}) => planRename(items, parts, info, existing, drawn);
const names = (result) => result.rows.map((row) => row.name);

test('text and a number name each file in turn, and keep its extension', () => {
  const items = [file('/a/x.JPG'), file('/a/y.jpg'), file('/a/z.png')];
  assert.deepEqual(names(plan(items, pattern(['text', { text: 'IMG-' }], ['number', { digits: '3' }]))), ['IMG-001.JPG', 'IMG-002.jpg', 'IMG-003.png']);
  assert.deepEqual(names(plan(items, pattern(['number', { start: 10, step: 5 }]))), ['10.JPG', '15.jpg', '20.png']);
});

test('counted by type, an episode and its subtitles share a number', () => {
  const items = [file('/s/a.mkv'), file('/s/a.srt'), file('/s/b.MKV'), file('/s/b.srt')];
  assert.deepEqual(names(plan(items, pattern(['text', { text: 'E' }], ['number', { digits: '2', perExtension: true }]))), ['E01.mkv', 'E01.srt', 'E02.MKV', 'E02.srt']);
});

test('a folder\'s name and a dotfile\'s are all stem, with no extension to keep', () => {
  const items = [folder('/a/My.Photos'), file('/a/.env'), file('/a/notes.txt')];
  assert.deepEqual(names(plan(items, pattern(['original'], ['text', { text: '_old' }]))), ['My.Photos_old', '.env_old', 'notes_old.txt']);
});

test('find and replace works on the name so far, or on the original while nothing has been written', () => {
  const items = [file('/a/a-b-a.txt')];
  assert.deepEqual(names(plan(items, pattern(['replace', { find: 'a', replace: 'o' }]))), ['o-b-o.txt']);
  assert.deepEqual(names(plan(items, pattern(['replace', { find: 'a', replace: 'o', all: false }]))), ['o-b-a.txt']);
  assert.deepEqual(names(plan(items, pattern(['replace', { find: '^(\\w)-', replace: '$1_', regex: true }]))), ['a_b-a.txt']);
  assert.deepEqual(names(plan(items, pattern(['text', { text: 'new-a' }], ['replace', { find: 'new', replace: 'old' }]))), ['old-a.txt']);
  assert.deepEqual(names(plan(items, pattern(['replace', { find: '', replace: 'x' }]))), ['a-b-a.txt']);
});

test('a regular expression that does not parse says so and leaves the name as it was', () => {
  const result = plan([file('/a/name.txt')], pattern(['replace', { find: '(', replace: 'x', regex: true }]));
  assert.equal(result.error, 'The regular expression isn’t valid');
  assert.deepEqual(names(result), ['name.txt']);
  assert.equal(plan([file('/a/name.txt')], pattern(['replace', { find: '(', replace: 'x' }])).error, undefined);
});

test('case, part of the name and the extension\'s case change what is there', () => {
  const items = [file('/a/my holiday-photo.JPG')];
  assert.deepEqual(names(plan(items, pattern(['case', { to: 'upper' }]))), ['MY HOLIDAY-PHOTO.JPG']);
  assert.deepEqual(names(plan(items, pattern(['case', { to: 'title' }]))), ['My Holiday-photo.JPG']);
  assert.deepEqual(names(plan(items, pattern(['substring', { start: 4, length: 7 }]))), ['holiday.JPG']);
  assert.deepEqual(names(plan(items, pattern(['original'], ['extension', { to: 'lower' }]))), ['my holiday-photo.jpg']);
  assert.deepEqual(names(plan([file('/a/😀😀ab.txt')], pattern(['substring', { start: 2, length: 2 }]))), ['😀a.txt']);
});

test('what a picture, a song and a video say of themselves goes into their names', () => {
  const photo = file('/a/p.jpg', { type: 'image/jpeg' });
  const song = file('/a/s.mp3', { type: 'audio/mpeg' });
  const clip = file('/a/v.mp4', { type: 'video/mp4' });
  const info = new Map([
    [photo.path, { photo: { takenAt: '2026-04-12 15:30:12', camera: 'X-T5', aperture: 2.8, iso: 400, exposureTime: '1/250' } }],
    [song.path, { media: { tags: { title: 'Song', artist: 'Band', track: '3/12', date: '2019-05-01' } } }],
    [clip.path, { media: { duration: 3725.4, bitrate: 6_000_000, video: { width: 1920, height: 1080, fps: 23.976023, bitrate: 0 } } }]
  ]);
  const one = (item, ...parts) => plan([item], pattern(...parts), { info }).rows[0].name;
  assert.equal(one(photo, ['photo-date', { format: 'YYYY-MM-DD_HH-mm-ss' }]), '2026-04-12_15-30-12.jpg');
  assert.equal(one(photo, ['photo', { field: 'camera' }], ['text', { text: '_' }], ['photo', { field: 'aperture' }], ['photo', { field: 'iso' }]), 'X-T5_f2.8ISO400.jpg');
  assert.equal(one(photo, ['photo', { field: 'exposureTime' }]), '1-250.jpg');
  assert.equal(one(photo, ['photo', { field: 'lens' }], ['text', { text: 'x' }]), 'x.jpg');
  assert.equal(one(song, ['music', { field: 'track', pad: true }], ['text', { text: ' ' }], ['music', { field: 'title' }]), '03 Song.mp3');
  assert.equal(one(song, ['music', { field: 'track', pad: false }], ['music', { field: 'year' }]), '32019.mp3');
  assert.equal(one(clip, ['video', { field: 'width' }], ['text', { text: 'x' }], ['video', { field: 'height' }], ['text', { text: '_' }], ['video', { field: 'fps' }]), '1920x1080_23.98.mp4');
  assert.equal(one(clip, ['video', { field: 'hh-mm-ss' }], ['text', { text: '_' }], ['video', { field: 'mm-ss' }], ['text', { text: '_' }], ['video', { field: 'bitrate' }]), '01-02-05_62-05_6000.mp4');
  assert.equal(one(file('/a/none.jpg'), ['photo-date', { format: 'YYYYMMDD' }], ['text', { text: 'n' }]), 'n.jpg');
});

test('a UUID or random characters stay the same for a file while the rest of the pattern changes', () => {
  const items = [file('/a/1.txt'), file('/a/2.txt')];
  const drawn = new Map();
  const [uuidPart, randomPart] = pattern(['uuid'], ['random', { length: 12, upper: false, lower: false, digits: true }]);
  const first = plan(items, [uuidPart], { drawn });
  const again = plan(items, [makePart('text', { text: 'x' }), uuidPart], { drawn });
  assert.match(first.rows[0].name, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.txt$/);
  assert.notEqual(first.rows[0].name, first.rows[1].name);
  assert.deepEqual(names(again), names(first).map((name) => `x${name}`));
  const random = plan(items, [randomPart], { drawn });
  assert.match(random.rows[0].name, /^\d{12}\.txt$/);
  assert.deepEqual(names(plan(items, [randomPart], { drawn })), names(random));
  assert.deepEqual(names(plan(items, pattern(['random', { upper: false, lower: false, digits: false }]))), ['.txt', '.txt']);
});

test('a slash from what a file says is no part of a name, and the name is trimmed and composed', () => {
  assert.deepEqual(names(plan([file('/a/b.txt')], pattern(['text', { text: '  a/b\\c\0 ' }]))), ['a-b-c.txt']);
  assert.deepEqual(names(plan([file('/a/b.txt')], pattern(['text', { text: 'Café' }]))), ['Café.txt']);
});

test('a name that is empty, a dot, too long, or taken is a problem; keeping one\'s own name is not', () => {
  const items = [file('/a/x.txt'), file('/a/y.txt')];
  const problems = (result) => result.rows.map((row) => row.problem);
  assert.deepEqual(problems(plan(items, pattern(['text', { text: ' ' }]))), ['empty', 'empty']);
  assert.deepEqual(problems(plan([folder('/a/f')], pattern(['text', { text: '..' }]))), ['invalid']);
  assert.deepEqual(problems(plan([file('/a/x.txt')], pattern(['text', { text: 'n'.repeat(252) }]))), ['long']);
  assert.deepEqual(problems(plan([file('/a/x.txt')], pattern(['text', { text: 'n'.repeat(251) }]))), [undefined]);
  assert.deepEqual(problems(plan(items, pattern(['text', { text: 'same' }]))), ['clash', 'clash']);
  assert.deepEqual(problems(plan([file('/a/x.txt')], pattern(['text', { text: 'other' }]), { existing: ['/a/x.txt', '/a/OTHER.TXT'] })), ['clash']);
  assert.deepEqual(problems(plan([file('/b/x.txt')], pattern(['text', { text: 'other' }]), { existing: ['/b/x.txt', '/a/other.txt'] })), [undefined]);
  // The name a file of the batch leaves is free for another of it.
  assert.deepEqual(problems(plan([file('/a/1.txt'), file('/a/2.txt')], pattern(['number', { start: 2 }]))), [undefined, undefined]);
  const kept = plan(items, pattern(['original']));
  assert.deepEqual(kept.rows.map((row) => [row.changed, row.problem]), [[false, undefined], [false, undefined]]);
  assert.equal(plan(items, pattern(['text', { text: 'q' }], ['number'])).rows[0].changed, true);
});
