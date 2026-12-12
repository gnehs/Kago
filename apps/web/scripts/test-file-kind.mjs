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
// Labels are read in English, whatever language this machine is set to.
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en'] }, configurable: true });
const { hasTextName, isTextFile, kindLabel, isMusicFile, isCueSheet, isSqliteFile, isSplatFile, officeKind, isRawName, isConvertedImage } = await import('../src/lib/format.ts');
const { fileKind, kindOfExtension, namedItem, thumbnailKind } = await import('../src/lib/fileKind.ts');
const { extensionOf, stemOf, suffixOf } = await import('../src/lib/paths.ts');

const file = (name, type = '', size = 100) => ({ kind: 'file', name, type, size });

test('names that say text are text, whatever the type registry makes of them', () => {
  for (const name of ['.env', '.env.local', '.ENV.production', 'Dockerfile', 'makefile', 'LICENSE', '.gitignore', '.gitattributes', '.editorconfig', '.dockerignore', '.npmrc', 'notes.TXT', 'main.ts', 'app.env', 'yarn.lock', 'a.gitignore']) {
    assert.equal(hasTextName(name), true, name);
  }
  for (const name of ['photo.jpg', 'Dockerfile.bak', 'README.pdf', '.DS_Store', 'env', 'archive', 'a.', '.']) {
    assert.equal(hasTextName(name), false, name);
  }
});

test('the editor opens a text name of any type, and a text type unless it is a video', () => {
  assert.equal(isTextFile(file('clip.ts', 'video/mp2t')), true);
  assert.equal(isTextFile(file('.env', 'application/octet-stream')), true);
  assert.equal(isTextFile(file('Dockerfile', '')), true);
  assert.equal(isTextFile(file('data', 'application/json')), true);
  assert.equal(isTextFile(file('notes', 'text/plain')), true);
  assert.equal(isTextFile(file('movie.mp2t', 'video/mp2t')), false);
  assert.equal(isTextFile(file('big.txt', 'text/plain', 3 * 1024 * 1024)), false);
  assert.equal(isTextFile({ kind: 'folder', name: 'src.txt', type: '', size: 0 }), false);
});

test('a dotfile has no extension for its icon, and the word after the last dot is the extension of any other name', () => {
  assert.equal(extensionOf('.env'), '');
  assert.equal(extensionOf('.gitignore'), '');
  assert.equal(extensionOf('Dockerfile'), '');
  assert.equal(extensionOf('a.'), '');
  assert.equal(extensionOf('Photo.JPG'), 'jpg');
  assert.equal(extensionOf('archive.tar.gz'), 'gz');
  assert.equal(extensionOf('.config.json'), 'json');
});

test('a dotfile\'s whole name is its stem, though its name after the dot is what text and media checks read', () => {
  assert.equal(suffixOf('.env'), 'env');
  assert.equal(suffixOf('.GitIgnore'), 'gitignore');
  assert.equal(suffixOf('Dockerfile'), '');
  assert.equal(suffixOf('a.'), '');
  assert.equal(suffixOf('.a.'), '');
  assert.equal(suffixOf('Photo.JPG'), 'jpg');
  assert.equal(stemOf('.env'), '.env');
  assert.equal(stemOf('Dockerfile'), 'Dockerfile');
  assert.equal(stemOf('film.zh-TW.srt'), 'film.zh-TW');
  assert.equal(stemOf('a.'), 'a');
});

test('the kind of a file: text names are prose or code, then the type, then the extension', () => {
  const kinds = {
    '.env': 'text', '.gitignore': 'text', 'Dockerfile': 'text', 'notes.md': 'text', 'main.ts': 'code', 'app.env': 'code', 'yarn.lock': 'code',
    'data.csv': 'sheet', 'book.xlsx': 'sheet', 'archive.tar.gz': 'archive', 'letter.docx': 'document', 'deck.key': 'slides', 'app.sqlite': 'database',
    'album.cue': 'audio', 'track.ape': 'audio', 'shot.dng': 'image', 'photo.HEIC': 'image', 'unknown.bin': 'file', '.DS_Store': 'file'
  };
  for (const [name, kind] of Object.entries(kinds)) assert.equal(fileKind(file(name)), kind, name);
  assert.equal(fileKind(file('clip.ts', 'video/mp2t')), 'code');
  assert.equal(fileKind(file('movie.mp4', 'video/mp4')), 'video');
  assert.equal(fileKind(file('picture', 'image/png')), 'image');
  assert.equal(fileKind(file('song.mid', 'audio/midi')), 'file');
  assert.equal(fileKind(file('readme', 'text/plain')), 'text');
  assert.equal(fileKind({ kind: 'folder', name: 'photos.jpg', type: '' }), 'folder');
});

test('a name alone stands in for a type where the type is what tells the kind', () => {
  assert.equal(kindOfExtension(''), 'file');
  assert.equal(kindOfExtension('jpg'), 'image');
  assert.equal(kindOfExtension('mkv'), 'video');
  assert.equal(kindOfExtension('mp3'), 'audio');
  assert.equal(kindOfExtension('pdf'), 'pdf');
  assert.equal(kindOfExtension('ts'), 'code');
  assert.deepEqual(namedItem('photo.jpg', false), { kind: 'file', type: 'image/*', name: 'photo.jpg' });
  assert.deepEqual(namedItem('.env', false), { kind: 'file', type: '', name: '.env' });
  assert.deepEqual(namedItem('photo.jpg', true), { kind: 'folder', type: '', name: 'photo.jpg' });
});

test('what an icon shows of a file', () => {
  assert.equal(thumbnailKind(file('a.png', 'image/png')), 'picture');
  assert.equal(thumbnailKind(file('a.png', 'image/png', 0)), null);
  assert.equal(thumbnailKind(file('a.mp4', 'video/mp4')), 'video');
  assert.equal(thumbnailKind(file('a.pdf', 'application/pdf')), 'page');
  assert.equal(thumbnailKind(file('scene.ply')), 'scene');
  assert.equal(thumbnailKind(file('trip.insv')), 'lens');
  assert.equal(thumbnailKind(file('.env')), 'text');
  assert.equal(thumbnailKind(file('Dockerfile')), 'text');
  assert.equal(thumbnailKind(file('deck.pptx')), 'page');
  assert.equal(thumbnailKind(file('blob.bin')), null);
});

test('the media a name tells, a dotfile\'s whole name included', () => {
  assert.equal(isRawName('IMG_1.CR3'), true);
  assert.equal(isRawName('.dng'), true);
  assert.equal(isRawName('IMG_1.jpg'), false);
  assert.equal(isConvertedImage(file('IMG_1.HEIC')), true);
  assert.equal(isConvertedImage(file('.heic')), true);
  assert.equal(isMusicFile(file('song.ape')), true);
  assert.equal(isMusicFile(file('.ape')), true);
  assert.equal(isMusicFile(file('song.mp3', 'audio/mpeg')), true);
  assert.equal(isMusicFile(file('song.mid', 'audio/midi')), false);
  assert.equal(isMusicFile(file('lyrics.lrc', 'audio/x-lrc')), false);
  assert.equal(isCueSheet(file('Album.CUE')), true);
  assert.equal(isCueSheet(file('.cue')), true);
  assert.equal(isSqliteFile(file('app.DB')), true);
  assert.equal(isSqliteFile(file('.db')), true);
  assert.equal(isSqliteFile(file('raw', 'application/x-sqlite3')), true);
  assert.equal(isSplatFile(file('room.splat')), true);
  assert.equal(isSplatFile(file('.ply')), true);
  assert.equal(officeKind(file('letter.docx')), 'document');
  assert.equal(officeKind(file('.xlsx')), 'sheet');
  assert.equal(officeKind(file('old.doc')), null);
});

test('the kind a file is listed as', () => {
  assert.equal(kindLabel({ kind: 'folder', name: 'a.txt', type: '' }), 'Folder');
  assert.equal(kindLabel(file('IMG.CR3', 'image/x-canon-cr3')), 'RAW image');
  assert.equal(kindLabel(file('a.mp4', 'video/mp4')), 'Video');
  assert.equal(kindLabel(file('a.ts', 'video/mp2t')), 'TS file');
  assert.equal(kindLabel(file('a.txt', 'text/plain')), 'Text document');
  assert.equal(kindLabel(file('.env', '')), 'ENV file');
  assert.equal(kindLabel(file('.gitignore', '')), 'GITIGNORE file');
  assert.equal(kindLabel(file('archive.tar.gz', 'application/gzip')), 'Archive');
  assert.equal(kindLabel(file('backup.Tar.GZ', '')), 'GZ file');
  assert.equal(kindLabel(file('Dockerfile', '')), 'File');
  assert.equal(kindLabel(file('a.', '')), 'File');
});
