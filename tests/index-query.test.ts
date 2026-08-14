import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex } from '../src/index/build.ts';
import { queryTerm, querySimilar } from '../src/index/query.ts';
import { InputError } from '../src/errors.ts';

let dbPath = '';

before(() => {
  dbPath = join(mkdtempSync(join(tmpdir(), 'wos-')), 'corpus.db');
  buildIndex({ bindingsPath: 'tests/fixtures/corpus/writing/bindings.jsonc', dbPath });
});

after(() => rmSync(dbPath, { force: true }));

test('queryTerm reports every occurrence of a Vietnamese term', () => {
  const envelope = queryTerm(dbPath, 'Đăng xuất');
  const occurrences = envelope.meta.occurrences as { key: string }[];
  assert.ok(occurrences.some((o) => o.key === 'auth.signOut'));
  assert.equal(envelope.meta.term, 'đăng xuất');
});

test('queryTerm returns zero occurrences for an absent term', () => {
  const envelope = queryTerm(dbPath, 'zzzznotpresent');
  assert.equal((envelope.meta.occurrences as unknown[]).length, 0);
  assert.equal(envelope.verdict, 'OK');
});

test('querySimilar finds the near-duplicate timeout message', () => {
  const envelope = querySimilar(
    dbPath,
    'The payment gateway timed out. You have not been charged.',
    0.6,
  );
  const matches = envelope.meta.matches as { key: string; score: number }[];
  const keys = matches.map((m) => m.key);
  assert.ok(keys.includes('errors.timeoutRetry'));
  assert.ok(matches.every((m) => m.score >= 0.6));
});

test('querySimilar orders matches by descending score then key', () => {
  const envelope = querySimilar(dbPath, 'The payment gateway timed out.', 0.3);
  const matches = envelope.meta.matches as { key: string; score: number }[];
  for (let i = 1; i < matches.length; i++) {
    const prev = matches[i - 1]!;
    const cur = matches[i]!;
    assert.ok(prev.score > cur.score || (prev.score === cur.score && prev.key <= cur.key));
  }
});

test('querySimilar returns nothing for unrelated text', () => {
  const envelope = querySimilar(dbPath, 'quantum chromodynamics lecture notes', 0.6);
  assert.equal((envelope.meta.matches as unknown[]).length, 0);
});

// Regression for the review finding that queryTerm/querySimilar opened the
// db through the create-capable openDb, so a client-supplied path that does
// not exist yet got silently created as an empty sqlite file instead of
// erroring -- contradicting spec §4.2/§6's "no tool writes to disk".
test('queryTerm on a nonexistent db path raises InputError and creates nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wos-query-missing-'));
  const missing = join(dir, 'does-not-exist.db');
  assert.throws(() => queryTerm(missing, 'hello'), InputError);
  assert.deepEqual(readdirSync(dir), []);
  rmSync(dir, { recursive: true, force: true });
});

test('querySimilar on a nonexistent db path raises InputError and creates nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wos-query-missing-'));
  const missing = join(dir, 'nested', 'does-not-exist.db');
  assert.throws(() => querySimilar(missing, 'hello', 0.6), InputError);
  assert.deepEqual(readdirSync(dir), []);
  rmSync(dir, { recursive: true, force: true });
});
