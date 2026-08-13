import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildContextPacket } from '../src/context/packet.ts';
import { loadBindings } from '../src/config/bindings.ts';
import { compileGlossary } from '../src/glossary/compile.ts';
import { InputError } from '../src/errors.ts';
import { main } from '../src/cli.ts';

const NEWPRODUCT = 'tests/fixtures/newproduct/writing/bindings.jsonc';
// This fixture has a componentMap and budgets but no glossary layers, no
// soul, and no tone matrix -- the "product has not written these yet" case
// every optional field must degrade gracefully against.
const BARE = 'tests/fixtures/corpus/writing/bindings.jsonc';

function termIds(terms: { id: string }[]): string[] {
  return terms.map((t) => t.id).sort();
}

// Required test 1: scoping is real, not a filter that passes everything.
test('scoping by component type includes a term used in that component and excludes one used only elsewhere', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  const ids = termIds(packet.glossary.terms);
  // "checkout" appears in cart.cta.checkout, which componentMap resolves to
  // "cta" -- in scope.
  assert.ok(ids.includes('checkout'), `expected "checkout" in scope, got ${ids.join(', ')}`);
  // "sign-out" appears only in auth.signOut / auth.signOutConfirm, neither
  // of which matches any componentMap pattern for this fixture -- out of
  // scope for "cta".
  assert.ok(!ids.includes('sign-out'), `expected "sign-out" out of scope, got ${ids.join(', ')}`);
});

// Required test 2: an explicit tag reaches the packet even with zero usage.
test('a glossary entry explicitly tagged to a component is included even when it appears in no string yet', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  const ids = termIds(packet.glossary.terms);
  assert.ok(
    ids.includes('loyalty-points'),
    `expected explicitly-tagged "loyalty-points" in scope, got ${ids.join(', ')}`,
  );
});

// Required test 3: --all is the escape hatch, not the default.
test('--all returns every compiled term, unfiltered by component type', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, all: true });
  const bindings = loadBindings(NEWPRODUCT);
  const expected = termIds(compileGlossary(bindings).terms);
  assert.deepEqual(termIds(packet.glossary.terms), expected);
  assert.deepEqual(expected, ['cancel', 'checkout', 'confirm', 'loyalty-points', 'sign-out']);
});

test('omitting both --component-type and --all yields an empty glossary scope, never a silent dump', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT });
  assert.deepEqual(packet.glossary.terms, []);
});

// Required test 4: soul is the file's text, or '' when unconfigured -- never a throw.
test('soul is the referenced file\'s exact text', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  assert.equal(packet.soul, readFileSync('tests/fixtures/newproduct/writing/soul.md', 'utf8'));
});

test('a bindings file with no soul configured yields an empty string, not a throw', () => {
  const packet = buildContextPacket({ bindingsPath: BARE, componentType: 'cta' });
  assert.equal(packet.soul, '');
});

// Required test 5: tone resolves by exact context match; an unmatched
// context (here: no tone matrix at all) yields null rather than throwing.
test('tone resolves the entry whose context matches the requested component type', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'error-message' });
  assert.deepEqual(packet.tone, {
    context: 'error-message',
    register: 'calm-direct',
    guidance: "State what happened, then the next action. No blame, no apology padding.",
  });
});

test('an unmatched tone context yields null, not a throw', () => {
  const packet = buildContextPacket({ bindingsPath: BARE, componentType: 'error-message' });
  assert.equal(packet.tone, null);
});

// Required test 6: budget is the component's configured budget, or null.
test('budget is the component type\'s configured budget', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  assert.equal(packet.budget, 25);
});

test('budget is null when the component type has no configured budget', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'error-message' });
  assert.equal(packet.budget, null);
});

// Required test 7: examples are capped, real, and deterministically ordered.
test('examples are capped by maxExamples and drawn from the corpus in deterministic order', () => {
  const packet = buildContextPacket({ bindingsPath: BARE, componentType: 'error-message', maxExamples: 2 });
  assert.equal(packet.examples.length, 2);
  assert.deepEqual(
    packet.examples.map((e) => [e.locale, e.key]),
    [
      ['en', 'errors.timeout'],
      ['en', 'errors.timeoutRetry'],
    ],
  );
});

// Required test 8: two runs over the same inputs are byte-identical.
test('two runs over the same inputs produce identical packets', () => {
  const first = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  const second = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  assert.deepEqual(first, second);
});

// Required test 9: a typo'd component type is a hard error, not an empty scope.
test('an unknown --component-type raises InputError rather than returning an empty packet', () => {
  assert.throws(
    () => buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'not-a-real-component' }),
    (error: unknown) => error instanceof InputError && /unknown component type/.test(error.message),
  );
});

test('the CLI surfaces an unknown --component-type as exit code 2', async () => {
  const original = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: string) => {
    stdout += chunk;
    return true;
  }) as typeof process.stdout.write;
  let exitCode: number;
  try {
    exitCode = await main([
      'context',
      '--bindings',
      NEWPRODUCT,
      '--component-type',
      'not-a-real-component',
    ]);
  } finally {
    process.stdout.write = original;
  }
  assert.equal(exitCode, 2);
  const envelope = JSON.parse(stdout) as { verdict: string };
  assert.equal(envelope.verdict, 'ERROR');
});

// Scope metadata: surface is carried through verbatim, locales come from bindings.
test('scope carries componentType, surface, and locales through unchanged', () => {
  const packet = buildContextPacket({
    bindingsPath: NEWPRODUCT,
    componentType: 'cta',
    surface: 'checkout / payment step',
  });
  assert.deepEqual(packet.scope, {
    componentType: 'cta',
    surface: 'checkout / payment step',
    locales: ['en', 'vi'],
  });
});

test('surface defaults to null when not supplied', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  assert.equal(packet.scope.surface, null);
});

test('glossary.hash matches compileGlossary\'s hash for the same bindings', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'cta' });
  const bindings = loadBindings(NEWPRODUCT);
  assert.equal(packet.glossary.hash, compileGlossary(bindings).hash);
});
