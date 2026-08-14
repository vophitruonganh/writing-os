// `i18n/missing-variable` fires at `error`, and on the first real corpus it
// produced eight findings that were all correct behaviour by the product:
// English writes `service{plural}` to inflect, Vietnamese does not inflect for
// number at all, so `{plural}` legitimately has no Vietnamese counterpart. A
// rule that blocks a merge over a property of a language is not calibrated.
//
// The fix is not to downgrade the rule -- a missing `{count}` is still a real
// bug that ships a sentence with a hole in it. It is to let a product declare
// which placeholder names are grammatical markers rather than data, per locale,
// in bindings where domain facts belong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLint } from '../src/lint/run.ts';

// A product whose EN strings inflect with {plural} and whose VI strings carry
// {count} but never {plural}.
function productWithPlural(prefix: string, bindingsPatch?: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync('tests/fixtures/exact-dup', root, { recursive: true });
  writeFileSync(
    join(root, 'locales', 'en', 'app.json'),
    JSON.stringify(
      {
        'cart.items': '{count} item{plural} in your cart',
        'cart.total': 'Total: {amount}',
      },
      null,
      2,
    ) + '\n',
  );
  writeFileSync(
    join(root, 'locales', 'vi', 'app.json'),
    JSON.stringify(
      {
        'cart.items': '{count} sản phẩm trong giỏ',
        'cart.total': 'Tổng cộng: {amount}',
      },
      null,
      2,
    ) + '\n',
  );
  if (bindingsPatch !== undefined) {
    const path = join(root, 'writing', 'bindings.jsonc');
    const patched = readFileSync(path, 'utf8').replace(/\}\s*$/, `,\n${bindingsPatch}\n}\n`);
    writeFileSync(path, patched);
  }
  return root;
}

function lintFindings(root: string): { rule: string; locale?: string; data?: unknown }[] {
  const { envelope } = runLint({ bindingsPath: join(root, 'writing', 'bindings.jsonc') });
  return envelope.findings;
}

test('without configuration, a plural marker absent in Vietnamese is still an error', () => {
  const findings = lintFindings(productWithPlural('wos-plural-default-'));
  const missing = findings.filter((f) => f.rule === 'i18n/missing-variable');
  assert.equal(missing.length, 1, 'the uncalibrated rule should still fire by default');
});

test('a placeholder declared optional for a locale stops firing there', () => {
  const root = productWithPlural(
    'wos-plural-optional-',
    '  "placeholders": { "optionalIn": { "vi": ["plural"] } }',
  );
  const missing = lintFindings(root).filter((f) => f.rule === 'i18n/missing-variable');
  assert.deepEqual(missing, [], 'declaring {plural} optional in vi should silence exactly this');
});

test('declaring one placeholder optional does not excuse a different one', () => {
  const root = productWithPlural(
    'wos-plural-scoped-',
    '  "placeholders": { "optionalIn": { "vi": ["plural"] } }',
  );
  // Drop {amount} from the Vietnamese side: that one carries data, and no
  // configuration was written for it.
  writeFileSync(
    join(root, 'locales', 'vi', 'app.json'),
    JSON.stringify(
      { 'cart.items': '{count} sản phẩm trong giỏ', 'cart.total': 'Tổng cộng' },
      null,
      2,
    ) + '\n',
  );
  const missing = lintFindings(root).filter((f) => f.rule === 'i18n/missing-variable');
  assert.equal(missing.length, 1);
  assert.deepEqual((missing[0]!.data as { variable: string }).variable, '{amount}');
});

test('optionality is per locale, not global', () => {
  const root = productWithPlural(
    'wos-plural-perlocale-',
    '  "placeholders": { "optionalIn": { "vi": ["plural"] } }',
  );
  // Now English is the one missing {plural} while Vietnamese has it. Nothing
  // was declared optional in `en`, so this must still fire.
  writeFileSync(
    join(root, 'locales', 'en', 'app.json'),
    JSON.stringify({ 'cart.items': '{count} items in your cart', 'cart.total': 'Total: {amount}' }, null, 2) + '\n',
  );
  writeFileSync(
    join(root, 'locales', 'vi', 'app.json'),
    JSON.stringify(
      { 'cart.items': '{count} sản phẩm{plural} trong giỏ', 'cart.total': 'Tổng cộng: {amount}' },
      null,
      2,
    ) + '\n',
  );
  const missing = lintFindings(root).filter((f) => f.rule === 'i18n/missing-variable');
  assert.equal(missing.length, 1);
  assert.equal(missing[0]!.locale, 'en');
});
