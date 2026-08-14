import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseJsonc } from '../src/config/jsonc.ts';

type Rules = { bannedSubstrings: string[]; allowedNonAscii: string[] };
type ContentPackShape = {
  placeholderMarkers?: string[];
  bannedPhrases?: Record<string, string[]>;
};

const rules = JSON.parse(readFileSync('tests/domain-leak.rules.json', 'utf8')) as Rules;

// The gate's banned-substring list must not need a second, manually
// maintained copy of every phrase a content pack already bans -- that is
// the same "two authorities for one value" failure Task 3 exists to
// prevent, just one level up: a marker added to
// knowledge/factory/content.jsonc (placeholderMarkers or any locale's
// bannedPhrases) is domain vocabulary by definition, and must extend this
// gate automatically rather than requiring a second edit here that can
// silently drift out of sync.
function bannedSubstringsFromContentPack(): string[] {
  const raw = readFileSync('knowledge/factory/content.jsonc', 'utf8');
  const pack = parseJsonc<ContentPackShape>(raw, 'knowledge/factory/content.jsonc');
  const fromBannedPhrases = Object.values(pack.bannedPhrases ?? {}).flat();
  return [...(pack.placeholderMarkers ?? []), ...fromBannedPhrases];
}

const bannedSubstrings = [...new Set([...rules.bannedSubstrings, ...bannedSubstringsFromContentPack()])];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out.sort();
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function stringLiterals(source: string): string[] {
  const matches = stripComments(source).match(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g) ?? [];
  return matches.map((m) => m.slice(1, -1));
}

test('no source file contains a raw control character other than newline/tab', () => {
  // A literal NUL (or other C0 control byte) inside a source file makes git
  // classify the whole file as binary -- `git diff`/`git grep` then degrade
  // to "Binary file ... matches" with no line numbers, silently defeating
  // the grep-based impact analysis GO-RULES.md requires before any change
  // (Phase E-F review finding 6, src/lint/baseline.ts's entryIdentity once
  // joined its fields on a literal '\0' instead of the ' ' escape). \n and
  // \t are the only control characters source text legitimately contains.
  const offenders: string[] = [];
  for (const file of sourceFiles('src')) {
    const raw = readFileSync(file, 'latin1');
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i);
      if (code < 0x20 && code !== 0x0a && code !== 0x09) {
        offenders.push(`${file}: control char 0x${code.toString(16).padStart(2, '0')} at byte ${i}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `raw control character in src/ (likely makes the file binary to git):\n${offenders.join('\n')}`);
});

test('no source file contains a non-ASCII string literal', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles('src')) {
    for (const literal of stringLiterals(readFileSync(file, 'utf8'))) {
      if (rules.allowedNonAscii.includes(literal)) continue;
      if (/[^\x00-\x7F]/.test(literal)) offenders.push(`${file}: ${literal}`);
    }
  }
  assert.deepEqual(offenders, [], `domain vocabulary leaked into src/:\n${offenders.join('\n')}`);
});

test('no source file contains a banned domain phrase', () => {
  // Scanned over stripComments() output, the same way the non-ASCII check
  // above (via stringLiterals) already ignores comments -- a marker like
  // "xxx" or "[placeholder]" naming itself inside a doc comment (this file
  // and src/lint/rules/content.ts both do exactly that) is not a leak.
  const offenders: string[] = [];
  for (const file of sourceFiles('src')) {
    const lowered = stripComments(readFileSync(file, 'utf8')).toLowerCase();
    for (const banned of bannedSubstrings) {
      if (lowered.includes(banned.toLowerCase())) offenders.push(`${file}: ${banned}`);
    }
  }
  assert.deepEqual(offenders, [], `banned phrase in src/:\n${offenders.join('\n')}`);
});

test('the banned list actually picks up every marker/phrase the factory content pack declares', () => {
  // Regression guard for the gate itself: if a future marker is added to
  // knowledge/factory/content.jsonc without a matching entry here, this is
  // the test that would catch the gate silently not extending.
  const fromPack = bannedSubstringsFromContentPack();
  assert.ok(fromPack.length > 0, 'expected the factory content pack to declare at least one marker/phrase');
  for (const phrase of fromPack) {
    assert.ok(
      bannedSubstrings.includes(phrase),
      `expected the derived banned list to include "${phrase}"`,
    );
  }
});

test('the gate actually detects a planted violation', () => {
  const planted = 'const message = "Đăng xuất";';
  const literals = stringLiterals(planted);
  assert.ok(literals.some((l) => /[^\x00-\x7F]/.test(l)));
});

test('the gate ignores non-ASCII inside comments', () => {
  const commented = '// Đăng xuất là canonical term\nconst a = "ok";';
  const literals = stringLiterals(commented);
  assert.deepEqual(literals, ['ok']);
});
