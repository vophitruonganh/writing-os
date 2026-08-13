import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildIndex } from '../src/index/build.ts';

const BINDINGS = 'tests/fixtures/corpus/writing/bindings.jsonc';
const AMBIGUOUS_BINDINGS = 'tests/fixtures/corpus/writing/bindings-ambiguous-componentmap.jsonc';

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

test('a failed rebuild rolls back rather than leaving the index empty', () => {
  const dbPath = tempDb();
  const first = buildIndex({ bindingsPath: BINDINGS, dbPath });
  assert.ok((first.meta.strings as number) > 0);

  // This bindings file targets the same corpus but has an ambiguous
  // componentMap, which makes resolveComponentType throw partway through
  // the insert loop -- after DROP/CREATE TABLE has already run inside this
  // build's transaction.
  assert.throws(
    () => buildIndex({ bindingsPath: AMBIGUOUS_BINDINGS, dbPath }),
    /ambiguous componentMap/,
  );

  const db = new DatabaseSync(dbPath);
  const row = db.prepare('SELECT COUNT(*) AS n FROM strings').get() as { n: number };
  assert.equal(row.n, first.meta.strings);
  db.close();
  rmSync(dbPath, { force: true });
});

test('stored text is NFC-normalized and char_len counts code points, not UTF-16 units', () => {
  const root = mkdtempSync(join(tmpdir(), 'wos-normalize-'));
  try {
    mkdirSync(join(root, 'locales', 'en'), { recursive: true });
    mkdirSync(join(root, 'writing'), { recursive: true });
    // 'a' + combining acute accent (NFD form of 'a-acute'), plus an
    // astral-plane emoji (2 UTF-16 code units, 1 code point). Built from
    // escapes rather than a literal precomposed character so the source
    // file itself cannot silently normalize the NFD sequence away.
    const nfdText = 'a\u0301 \u{1F44D}';
    writeFileSync(
      join(root, 'locales', 'en', 'app.json'),
      JSON.stringify({ cta: { checkout: nfdText } }),
    );
    const bindingsPath = join(root, 'writing', 'bindings.jsonc');
    writeFileSync(
      bindingsPath,
      JSON.stringify({
        product: 'normalize-fixture',
        locales: ['en'],
        i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
        componentMap: {},
        budgets: {},
      }),
    );
    const dbPath = tempDb();
    buildIndex({ bindingsPath, dbPath });

    const db = new DatabaseSync(dbPath);
    const row = db.prepare('SELECT text, char_len FROM strings').get() as {
      text: string;
      char_len: number;
    };
    const expectedText = nfdText.normalize('NFC');
    assert.equal(row.text, expectedText);
    assert.equal(row.char_len, [...expectedText].length);
    // The emoji collapses 2 UTF-16 units into 1 code point, so char_len must
    // differ from the raw UTF-16 length once normalized.
    assert.notEqual(row.char_len, expectedText.length);
    db.close();
    rmSync(dbPath, { force: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
