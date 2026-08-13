import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildIndex } from '../src/index/build.ts';

const BINDINGS = 'tests/fixtures/corpus/writing/bindings.jsonc';

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), 'wos-')), 'corpus.db');
}

test('build writes one row per string and reports counts', () => {
  const dbPath = tempDb();
  const envelope = buildIndex({ bindingsPath: BINDINGS, dbPath });
  assert.equal(envelope.command, 'index build');
  assert.equal(envelope.verdict, 'OK');
  const db = new DatabaseSync(dbPath);
  const row = db.prepare('SELECT COUNT(*) AS n FROM strings').get() as { n: number };
  assert.equal(row.n, envelope.meta.strings);
  assert.ok(row.n >= 12);
  db.close();
  rmSync(dbPath, { force: true });
});

test('build populates the inverted token index', () => {
  const dbPath = tempDb();
  buildIndex({ bindingsPath: BINDINGS, dbPath });
  const db = new DatabaseSync(dbPath);
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM tokens WHERE token = ?')
    .get('đăng') as { n: number };
  assert.ok(row.n >= 2);
  db.close();
  rmSync(dbPath, { force: true });
});

test('rebuilding over an existing database is idempotent', () => {
  const dbPath = tempDb();
  const first = buildIndex({ bindingsPath: BINDINGS, dbPath });
  const second = buildIndex({ bindingsPath: BINDINGS, dbPath });
  assert.deepEqual(first.meta, second.meta);
  rmSync(dbPath, { force: true });
});

test('build rejects a bindings path that does not exist', () => {
  assert.throws(() => buildIndex({ bindingsPath: 'nope.jsonc', dbPath: tempDb() }), /cannot read/);
});
