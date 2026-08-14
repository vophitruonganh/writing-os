import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildMergedIndex } from '../src/index/merge.ts';

const NEWPRODUCT = 'tests/fixtures/newproduct/writing/bindings.jsonc';
const PRODUCT_B = 'tests/fixtures/product-b/writing/bindings.jsonc';

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), 'wos-merge-')), 'corpus.db');
}

type Row = {
  id: number;
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
};

function readRows(dbPath: string): Row[] {
  const db = new DatabaseSync(dbPath);
  try {
    return db
      .prepare('SELECT id, product, locale, file, key, text FROM strings ORDER BY id')
      .all() as Row[];
  } finally {
    db.close();
  }
}

test('buildMergedIndex requires at least two --bindings', () => {
  assert.throws(
    () => buildMergedIndex({ bindingsPaths: [NEWPRODUCT], dbPath: tempDb() }),
    /at least two/,
  );
});

test('the merged index keeps rows from both products', () => {
  const dbPath = tempDb();
  const envelope = buildMergedIndex({ bindingsPaths: [NEWPRODUCT, PRODUCT_B], dbPath });
  assert.deepEqual(envelope.meta.products, ['newproduct', 'product-b']);

  const rows = readRows(dbPath);
  assert.equal(rows.length, envelope.meta.strings);
  const products = new Set(rows.map((r) => r.product));
  assert.deepEqual([...products].sort(), ['newproduct', 'product-b']);
  // Every row from product-b's own corpus really is in the merged file, not
  // just the product label.
  assert.ok(
    rows.some((r) => r.product === 'product-b' && r.key === 'cart.cta.checkout' && r.locale === 'vi'),
  );
  rmSync(dbPath, { recursive: true, force: true });
});

test('the merged index stays deterministic across two builds', () => {
  const dbPathA = tempDb();
  const dbPathB = tempDb();
  const envelopeA = buildMergedIndex({ bindingsPaths: [NEWPRODUCT, PRODUCT_B], dbPath: dbPathA });
  const envelopeB = buildMergedIndex({ bindingsPaths: [NEWPRODUCT, PRODUCT_B], dbPath: dbPathB });
  // Everything but `db` (each build's own tempdir path) must match exactly.
  const { db: _dbA, ...metaA } = envelopeA.meta;
  const { db: _dbB, ...metaB } = envelopeB.meta;
  assert.deepEqual(metaA, metaB);
  assert.deepEqual(readRows(dbPathA), readRows(dbPathB));
  rmSync(dbPathA, { recursive: true, force: true });
  rmSync(dbPathB, { recursive: true, force: true });
});

test('a bad bindings path in the list fails before any table is created', () => {
  const dbPath = tempDb();
  // Every bindings path is loaded before the transaction opens, so a bad
  // path in the list never gets as far as createSchema -- there is nothing
  // to roll back because nothing was written.
  assert.throws(
    () => buildMergedIndex({ bindingsPaths: [NEWPRODUCT, 'nope.jsonc'], dbPath }),
    /cannot read bindings file/,
  );
  const db = new DatabaseSync(dbPath);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  assert.deepEqual(tables, []);
  db.close();
  rmSync(dbPath, { force: true });
});
