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
