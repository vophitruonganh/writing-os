// Content-pack-driven rules: placeholder markers left in shipped copy, and
// locale-scoped banned phrases. Both match against `ctx.content`, loaded
// from the JSONC file `bindings.content.pack` points at (never from a
// literal in this module -- the domain-leak gate forbids that, and the
// point of a data pack is that a team edits phrases without touching code).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bindings } from '../../config/bindings.ts';
import { InputError } from '../../errors.ts';
import { parseJsonc } from '../../config/jsonc.ts';
import { tokenize } from '../../corpus/tokenize.ts';
import type { ContentPack, Rule, RuleContext, RuleFinding } from '../types.ts';

// Loads and validates the content pack named by bindings.content.pack. A
// missing path is `null` by construction (src/config/bindings.ts), not an
// empty string, so there is no "typo looks like an empty pack" failure mode
// to guard against here the way glossary layers had to.
export function loadContentPack(bindings: Bindings): ContentPack {
  if (bindings.content.pack === null) {
    return { placeholderMarkers: [], bannedPhrases: {}, styleGroups: {} };
  }
  const packPath = bindings.content.pack;
  let raw: string;
  try {
    raw = readFileSync(join(bindings.root, packPath), 'utf8');
  } catch {
    throw new InputError(`content pack not found: ${packPath}`);
  }
  const parsed = parseJsonc<Record<string, unknown>>(raw, packPath);
  // A misspelled top-level field (`"placeholderMarker"` for
  // `"placeholderMarkers"`) must not compile silently to a pack with that
  // section empty -- the same "a typo must not look like an empty layer"
  // failure src/glossary/compile.ts's readLayer guards against for term
  // fields, one level up here for the pack's own shape.
  for (const field of Object.keys(parsed)) {
    if (!KNOWN_CONTENT_FIELDS.has(field)) {
      throw new InputError(`${packPath}: unrecognised field "${field}"`);
    }
  }
  return {
    // NFC-normalised here, at the one place a marker/phrase enters the
    // compiled pack, so markerMatches' literal-substring branch (the
    // bracketed/punctuated markers that skip tokenize()'s own NFC pass)
    // always compares against text that src/lint/run.ts has already
    // NFC-normalised on the other side. Without this, a pack authored (or
    // round-tripped) in NFD silently never matches -- same characters,
    // different code points.
    placeholderMarkers: normalizeAll(
      asStringArray(parsed.placeholderMarkers, packPath, 'placeholderMarkers'),
    ),
    bannedPhrases: normalizeLocaleListMap(
      asLocaleListMap(parsed.bannedPhrases, packPath, 'bannedPhrases'),
    ),
    // styleGroups is Task 6's field; Task 4 only needs the pack to tolerate
    // its absence so knowledge/factory/content.jsonc does not have to carry
    // an empty object it does not use yet. Component-type ids, not locale
    // prose, so NFC-normalising them is unnecessary (though harmless).
    styleGroups:
      parsed.styleGroups === undefined
        ? {}
        : asLocaleListMap(parsed.styleGroups, packPath, 'styleGroups'),
  };
}

const KNOWN_CONTENT_FIELDS = new Set(['placeholderMarkers', 'bannedPhrases', 'styleGroups']);

function normalizeAll(values: string[]): string[] {
  return values.map((value) => value.normalize('NFC'));
}

function normalizeLocaleListMap(map: Record<string, string[]>): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [locale, values] of Object.entries(map)) {
    result[locale] = normalizeAll(values);
  }
  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asStringArray(value: unknown, packPath: string, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || v.length === 0)) {
    throw new InputError(`${packPath}: ${field} must be an array of non-empty strings`);
  }
  return value;
}

function asLocaleListMap(
  value: unknown,
  packPath: string,
  field: string,
): Record<string, string[]> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new InputError(`${packPath}: ${field} must be an object of locale -> string[]`);
  }
  const result: Record<string, string[]> = {};
  for (const [locale, list] of Object.entries(value)) {
    if (!Array.isArray(list) || list.some((v) => typeof v !== 'string' || v.length === 0)) {
      throw new InputError(`${packPath}: ${field}.${locale} must be an array of non-empty strings`);
    }
    result[locale] = list;
  }
  return result;
}

// A marker made only of letters, digits, and internal spaces is matched as a
// whole word (or word sequence): "xxx" must not fire inside "xxxlarge", and
// an ASCII `\b` would get that wrong the moment the surrounding text is
// Vietnamese (it splits on diacritics, which are combining marks to it, not
// word characters). Tokenizing both sides and comparing token sequences
// sidesteps that entirely -- see src/corpus/tokenize.ts.
//
// A marker containing anything else (brackets, punctuation) is matched as a
// literal case-insensitive substring instead: "[placeholder]" must match the
// brackets too, not just the word inside them.
const WORD_LIKE_MARKER = /^[\p{L}\p{N}\s]+$/u;

function containsTokenSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[start + offset] !== needle[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function markerMatches(text: string, marker: string): boolean {
  if (WORD_LIKE_MARKER.test(marker)) {
    return containsTokenSequence(tokenize(text), tokenize(marker));
  }
  return text.toLowerCase().includes(marker.toLowerCase());
}

// Both content rules stop at the first matching entry per string: a data
// pack listing several overlapping markers should not spam one finding per
// match on the same key/locale, and iteration order is the pack's authored
// array order (deterministic, not a Set/Map).
function firstMatch(text: string, markers: string[]): string | undefined {
  return markers.find((marker) => markerMatches(text, marker));
}

function checkPlaceholder(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    const marker = firstMatch(target.text, ctx.content.placeholderMarkers);
    if (marker === undefined) continue;
    findings.push({
      rule: 'content/placeholder',
      message: `text matches placeholder marker "${marker}"`,
      file: target.file,
      key: target.key,
      locale: target.locale,
      data: { marker },
    });
  }
  return findings;
}

function checkBannedPhrase(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    // A locale with no banned-phrase list (or a pack that never mentions it)
    // must simply produce no findings, not throw -- an empty list is a
    // legitimate "nothing banned for this locale yet" state.
    const phrases = ctx.content.bannedPhrases[target.locale] ?? [];
    const phrase = firstMatch(target.text, phrases);
    if (phrase === undefined) continue;
    findings.push({
      rule: 'content/banned-phrase',
      message: `text contains banned phrase "${phrase}" for locale ${target.locale}`,
      file: target.file,
      key: target.key,
      locale: target.locale,
      data: { phrase },
    });
  }
  return findings;
}

export const placeholderRule: Rule = {
  id: 'content/placeholder',
  defaultSeverity: 'error',
  check: checkPlaceholder,
};

export const bannedPhraseRule: Rule = {
  id: 'content/banned-phrase',
  defaultSeverity: 'warn',
  check: checkBannedPhrase,
};
