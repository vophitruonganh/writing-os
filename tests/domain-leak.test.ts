import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

type Rules = { bannedSubstrings: string[]; allowedNonAscii: string[] };

const rules = JSON.parse(readFileSync('tests/domain-leak.rules.json', 'utf8')) as Rules;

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
  const offenders: string[] = [];
  for (const file of sourceFiles('src')) {
    const lowered = readFileSync(file, 'utf8').toLowerCase();
    for (const banned of rules.bannedSubstrings) {
      if (lowered.includes(banned)) offenders.push(`${file}: ${banned}`);
    }
  }
  assert.deepEqual(offenders, [], `banned phrase in src/:\n${offenders.join('\n')}`);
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
