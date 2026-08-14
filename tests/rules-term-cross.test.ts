import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBindings } from '../src/config/bindings.ts';
import { compileGlossary } from '../src/glossary/compile.ts';
import { crossProductDriftRule, type ProductGlossary } from '../src/lint/rules/term-cross.ts';
import type { CompiledGlossary } from '../src/glossary/types.ts';

const NEWPRODUCT = 'tests/fixtures/newproduct/writing/bindings.jsonc';
const PRODUCT_B = 'tests/fixtures/product-b/writing/bindings.jsonc';

function loadCompiled(bindingsPath: string): ProductGlossary {
  const bindings = loadBindings(bindingsPath);
  return { product: bindings.product, glossary: compileGlossary(bindings) };
}

test('term/cross-product-drift defaults to warn', () => {
  assert.equal(crossProductDriftRule.id, 'term/cross-product-drift');
  assert.equal(crossProductDriftRule.defaultSeverity, 'warn');
});

test('a term id present in both products with the same canonical produces no finding', () => {
  const newproduct = loadCompiled(NEWPRODUCT);
  const productB = loadCompiled(PRODUCT_B);
  const findings = crossProductDriftRule.check([newproduct, productB]);
  // "sign-out" is layered identically (same canonical.vi) in both fixtures.
  assert.deepEqual(
    findings.filter((f) => f.data?.term === 'sign-out'),
    [],
  );
});

test('a term id present in both products with a different canonical.vi fires exactly one finding naming both products and both terms', () => {
  const newproduct = loadCompiled(NEWPRODUCT);
  const productB = loadCompiled(PRODUCT_B);
  const findings = crossProductDriftRule.check([newproduct, productB]);
  const checkoutFindings = findings.filter((f) => f.data?.term === 'checkout');
  assert.equal(checkoutFindings.length, 1);
  const finding = checkoutFindings[0]!;
  assert.equal(finding.rule, 'term/cross-product-drift');
  assert.equal(finding.locale, 'vi');
  assert.deepEqual((finding.data!.products as string[]).sort(), ['newproduct', 'product-b']);
  assert.deepEqual(finding.data!.canonicals, {
    newproduct: 'Thanh toán',
    'product-b': 'Trả tiền',
  });
  assert.ok(finding.message.includes('newproduct'));
  assert.ok(finding.message.includes('product-b'));
  assert.ok(finding.message.includes('Thanh toán'));
  assert.ok(finding.message.includes('Trả tiền'));
});

test('a term present in only one product produces no finding', () => {
  const newproduct = loadCompiled(NEWPRODUCT);
  const productB = loadCompiled(PRODUCT_B);
  const findings = crossProductDriftRule.check([newproduct, productB]);
  // "loyalty-points" only exists in newproduct's glossary.
  assert.deepEqual(
    findings.filter((f) => f.data?.term === 'loyalty-points'),
    [],
  );
});

test('order of the input array does not change the finding set', () => {
  const newproduct = loadCompiled(NEWPRODUCT);
  const productB = loadCompiled(PRODUCT_B);
  const forward = crossProductDriftRule.check([newproduct, productB]);
  const backward = crossProductDriftRule.check([productB, newproduct]);
  assert.deepEqual(forward, backward);
});

// --- direct-construction tests, mirroring rules-term.test.ts's pattern ---

function glossaryOf(terms: CompiledGlossary['terms']): CompiledGlossary {
  return { terms, layers: [], hash: 'sha256:test' };
}

test('an empty canonical map on either side never throws and never fires', () => {
  const a: ProductGlossary = {
    product: 'a',
    glossary: glossaryOf([{ id: 'cancel', canonical: {}, forbidden: {}, note: '', provenance: {} }]),
  };
  const b: ProductGlossary = {
    product: 'b',
    glossary: glossaryOf([
      { id: 'cancel', canonical: { en: 'Cancel' }, forbidden: {}, note: '', provenance: {} },
    ]),
  };
  assert.deepEqual(crossProductDriftRule.check([a, b]), []);
});

test('three products: drift is reported per differing pair, not just against the first', () => {
  const make = (product: string, canonical: string): ProductGlossary => ({
    product,
    glossary: glossaryOf([
      { id: 'confirm', canonical: { vi: canonical }, forbidden: {}, note: '', provenance: {} },
    ]),
  });
  const findings = crossProductDriftRule.check([
    make('alpha', 'Xác nhận'),
    make('beta', 'Đồng ý'),
    make('gamma', 'Xác nhận'),
  ]);
  // alpha/beta differ, beta/gamma differ, alpha/gamma agree.
  assert.equal(findings.length, 2);
  const pairs = findings.map((f) => (f.data!.products as string[]).slice().sort().join(','));
  assert.deepEqual(pairs.sort(), ['alpha,beta', 'beta,gamma']);
});
