import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildContextPacket, DEFAULT_MAX_EXAMPLES } from '../src/context/packet.ts';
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
// The cap is allocated across locales (one from each of "en"/"vi" here,
// since ceil(2 / 2 locales) == 1 per locale) rather than taken as a prefix
// of the corpus's (locale, file, key) sort -- a plain prefix would draw
// both examples from "en" alone and hand the writer agent nothing to work
// from in "vi".
test('examples are capped by maxExamples, drawn from the corpus, and deterministically ordered', () => {
  const packet = buildContextPacket({ bindingsPath: BARE, componentType: 'error-message', maxExamples: 2 });
  assert.equal(packet.examples.length, 2);
  assert.deepEqual(
    packet.examples.map((e) => [e.locale, e.key]),
    [
      ['en', 'errors.timeout'],
      ['vi', 'errors.timeout'],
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

// Runs `main` and captures its stdout/exit code -- used below to exercise
// parseArgs's `true`-flag ambiguity at the CLI layer, which buildContextPacket
// alone can't reach (parseArgs runs in cli.ts, before buildContextPacket is
// ever called).
async function runCli(argv: string[]): Promise<{ exitCode: number; stdout: string }> {
  const original = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: string) => {
    stdout += chunk;
    return true;
  }) as typeof process.stdout.write;
  try {
    const exitCode = await main(argv);
    return { exitCode, stdout };
  } finally {
    process.stdout.write = original;
  }
}

// A flag followed by another `--flag` (or last on the line) parses to
// boolean `true` in parseArgs, not a missing value. Both shapes below must
// be rejected as bad input (exit 2), not silently resolve componentType to
// undefined -- see the CLI review finding this closes.
test('--component-type followed by another flag with no value raises exit 2, not a silently-empty scope', async () => {
  const { exitCode, stdout } = await runCli([
    'context',
    '--component-type',
    '--bindings',
    NEWPRODUCT,
  ]);
  assert.equal(exitCode, 2);
  assert.equal((JSON.parse(stdout) as { verdict: string }).verdict, 'ERROR');
});

test('--component-type as the last token on the line raises exit 2, not a silently-empty scope', async () => {
  const { exitCode, stdout } = await runCli(['context', '--bindings', NEWPRODUCT, '--component-type']);
  assert.equal(exitCode, 2);
  assert.equal((JSON.parse(stdout) as { verdict: string }).verdict, 'ERROR');
});

test('--all=true raises exit 2 rather than degrading to a scoped packet', async () => {
  const { exitCode, stdout } = await runCli(['context', '--bindings', NEWPRODUCT, '--all=true']);
  assert.equal(exitCode, 2);
  assert.equal((JSON.parse(stdout) as { verdict: string }).verdict, 'ERROR');
});

test('--all true raises exit 2 rather than degrading to a scoped packet', async () => {
  const { exitCode, stdout } = await runCli(['context', '--bindings', NEWPRODUCT, '--all', 'true']);
  assert.equal(exitCode, 2);
  assert.equal((JSON.parse(stdout) as { verdict: string }).verdict, 'ERROR');
});

// A component type declared only in bindings.budgets (not componentMap or
// glossary.componentTags) is a product-configured type, not a typo -- see
// the review finding this closes. newproduct's bindings declare a "toast"
// budget with no componentMap entry or tag for it.
test('a component type known only through bindings.budgets is accepted, not rejected as unknown', () => {
  const packet = buildContextPacket({ bindingsPath: NEWPRODUCT, componentType: 'toast' });
  assert.equal(packet.budget, 90);
});

// Required test 7 (extended): the naive-fixture failure mode. buildExamples
// used to take a plain prefix of scopedTargets, which sorts by locale first
// -- so any component with at least `maxExamples` strings in its first
// locale alone would starve every other locale of examples entirely. This
// fixture deliberately has more "cta" keys per locale than the default cap.
function makeManyLocaleProduct(): string {
  const root = mkdtempSync(join(tmpdir(), 'wos-context-examples-'));
  const locales = ['en', 'vi'];
  for (const locale of locales) {
    mkdirSync(join(root, 'locales', locale), { recursive: true });
    const entries: Record<string, string> = {};
    for (let i = 0; i < 8; i++) {
      entries[`cta.item${i}`] = `${locale}-cta-${i}`;
    }
    writeFileSync(join(root, 'locales', locale, 'app.json'), JSON.stringify(entries));
  }
  mkdirSync(join(root, 'writing'), { recursive: true });
  const bindingsPath = join(root, 'writing', 'bindings.jsonc');
  writeFileSync(
    bindingsPath,
    JSON.stringify({
      product: 'many-locale-examples',
      locales,
      i18n: [{ path: 'locales/{locale}/*.json', format: 'nested-json' }],
      componentMap: { cta: 'cta.*' },
      budgets: {},
    }),
  );
  return bindingsPath;
}

test('examples are allocated across every scoped locale, not taken as a prefix of the first locale alone', () => {
  const bindingsPath = makeManyLocaleProduct();
  const packet = buildContextPacket({ bindingsPath, componentType: 'cta' });
  assert.equal(packet.examples.length, DEFAULT_MAX_EXAMPLES);
  const localesSeen = new Set(packet.examples.map((e) => e.locale));
  for (const locale of packet.scope.locales) {
    assert.ok(localesSeen.has(locale), `expected locale "${locale}" represented in examples`);
  }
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
