import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveComponentType } from '../src/index/schema.ts';
import { InputError } from '../src/errors.ts';

test('resolveComponentType prefers an exact pattern over a catch-all regardless of name order', () => {
  // "aall" sorts before "zbutton" alphabetically, but the catch-all must
  // still lose to the exact, zero-wildcard pattern.
  const componentMap = { zbutton: 'errors.login.title', aall: '*' };
  assert.equal(resolveComponentType(componentMap, 'errors.login.title'), 'zbutton');
});

test('resolveComponentType prefers fewer wildcards over more', () => {
  const componentMap = { narrow: 'cart.cta.*', wide: '*.cta.*' };
  assert.equal(resolveComponentType(componentMap, 'cart.cta.checkout'), 'narrow');
});

test('resolveComponentType throws on a genuine specificity tie', () => {
  const componentMap = { componentA: 'cart.cta.*', componentB: '*.checkout' };
  assert.throws(
    () => resolveComponentType(componentMap, 'cart.cta.checkout'),
    (error: unknown) =>
      error instanceof InputError &&
      /componentA/.test(error.message) &&
      /componentB/.test(error.message),
  );
});

test('resolveComponentType returns null when nothing matches', () => {
  assert.equal(resolveComponentType({ cta: 'cart.cta.*' }, 'onboarding.welcome'), null);
});
