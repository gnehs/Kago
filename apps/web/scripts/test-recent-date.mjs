import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = new URL('../src/', import.meta.url);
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
const { formatRecentDate } = await import('../src/lib/format.ts');
const now = new Date(2027, 0, 1, 0, 30).getTime();
const at = (...parts) => formatRecentDate(new Date(...parts).getTime(), now);

test('days are told apart by the calendar, not by 24 hours', () => {
  assert.match(at(2027, 0, 1, 0, 5), /^Today /);
  assert.match(at(2026, 11, 31, 23, 50), /^Yesterday /);
});

test('the year is there only when it is another one', () => {
  assert.match(at(2026, 11, 30, 9), /2026/);
  assert.doesNotMatch(formatRecentDate(new Date(2026, 5, 3, 9).getTime(), new Date(2026, 11, 30).getTime()), /2026/);
});

test('a time to come is given as a date', () => {
  assert.doesNotMatch(at(2027, 0, 2, 9), /Today|Yesterday/);
});
