import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flattenJson } from '../src/corpus/flatten.ts';

test('flattens nested objects with dot paths', () => {
  assert.deepEqual(flattenJson({ errors: { timeout: 'Timed out' } }), [
    { key: 'errors.timeout', text: 'Timed out' },
  ]);
});

test('flat objects are just depth-one nesting', () => {
  assert.deepEqual(flattenJson({ 'errors.timeout': 'Timed out' }), [
    { key: 'errors.timeout', text: 'Timed out' },
  ]);
});

test('emits keys in sorted order regardless of insertion order', () => {
  const keys = flattenJson({ b: 'B', a: 'A' }).map((kv) => kv.key);
  assert.deepEqual(keys, ['a', 'b']);
});

test('indexes array members numerically', () => {
  assert.deepEqual(flattenJson({ tips: ['one', 'two'] }), [
    { key: 'tips.0', text: 'one' },
    { key: 'tips.1', text: 'two' },
  ]);
});

test('skips non-string leaves', () => {
  assert.deepEqual(flattenJson({ a: 1, b: null, c: true, d: 'keep' }), [
    { key: 'd', text: 'keep' },
  ]);
});

test('sorts by the full emitted dot-path, not level-by-level', () => {
  // '-' (0x2D) sorts before '.' (0x2E), so the hyphenated key comes first
  // even though it is shallower than the nested one.
  const keys = flattenJson({ a: { b: 'nested' }, 'a-b': 'hyphen' }).map((kv) => kv.key);
  assert.deepEqual(keys, ['a-b', 'a.b']);
});

test('array indices are sorted lexicographically like any other key', () => {
  const eleven = Array.from({ length: 11 }, (_, i) => `v${i}`);
  const keys = flattenJson({ t: eleven }).map((kv) => kv.key);
  assert.deepEqual(keys, [
    't.0', 't.1', 't.10', 't.2', 't.3', 't.4', 't.5', 't.6', 't.7', 't.8', 't.9',
  ]);
});
