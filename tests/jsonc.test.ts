import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripJsonComments, parseJsonc } from '../src/config/jsonc.ts';

test('strips line comments', () => {
  assert.equal(stripJsonComments('{"a":1} // tail'), '{"a":1}        ');
});

test('strips block comments', () => {
  assert.equal(stripJsonComments('{/* x */"a":1}'), '{       "a":1}');
});

test('does not strip comment markers inside strings', () => {
  const src = '{"url":"https://a.b//c","note":"/* keep */"}';
  assert.equal(stripJsonComments(src), src);
});

test('handles escaped quotes inside strings', () => {
  const src = '{"a":"say \\" // not a comment"}';
  assert.equal(stripJsonComments(src), src);
});

test('parseJsonc drops trailing commas', () => {
  assert.deepEqual(parseJsonc('{"a":[1,2,],}', 'x'), { a: [1, 2] });
});

test('parseJsonc throws InputError naming the source', () => {
  assert.throws(() => parseJsonc('{oops', 'bindings.jsonc'), /bindings\.jsonc/);
});
