// A writer proposing a new i18n key needs two independent checks before
// generation ever starts: does the key's *shape* conform to the product's
// naming convention (bindings.keyNaming), and -- when proposed alongside
// candidate text -- does an existing string already carry the same
// meaning, so a synonym never enters the corpus in place of a reused key.
// The second check is not a verdict input (spec §4.5's table has no row for
// it): this command runs before `run start` even exists, while a writer is
// still choosing a key, so nothing here feeds the kernel-owned run
// directory Task 2-5 built. It reuses Phase A's similarity code
// (src/index/query.ts's querySimilar, itself built on
// src/index/similarity.ts's jaccard) rather than re-implementing matching
// a second time -- exactly the kind of second authority for one value this
// project treats as its most dangerous class of bug.
import { existsSync } from 'node:fs';
import type { Bindings } from '../config/bindings.ts';
import type { Finding } from '../envelope.ts';
import { InputError } from '../errors.ts';
import { querySimilar } from '../index/query.ts';

export type SimilarMatch = {
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
  score: number;
};

// Three states, not a boolean: `requested: false` means no `--text` was
// given at all, so there is nothing to say about similarity. `available:
// false` means text was given but no index could be consulted -- either no
// `--index` was configured or the path does not resolve to a usable
// database. Collapsing "not asked" and "asked but unavailable" into one
// falsy value would make a writer who forgot `--text` indistinguishable
// from one whose index is broken.
export type SimilarityCheck =
  | { requested: false }
  | { requested: true; available: false; reason: string }
  | { requested: true; available: true; threshold: number; matches: SimilarMatch[] };

export type KeyCheckResult = {
  key: string;
  pattern: string;
  shapeOk: boolean;
  slugMaxWords: number;
  slugWordCount: number | null;
  slugOk: boolean;
  similarity: SimilarityCheck;
};

const DEFAULT_SIMILARITY_THRESHOLD = 0.6;

// Splits `bindings.keyNaming.pattern` (e.g. "<domain>.<component>.<slug>")
// on its literal dots into placeholder/literal segments, and checks `key`
// segment-by-segment against them. A placeholder segment (`<name>`) accepts
// any non-empty text; a literal segment must match the key exactly, so a
// product that wants to fix one segment of its convention (e.g. every key
// starting with "errors") can still express that in the pattern. The
// segment named "slug" is the one `slugMaxWords` governs, counted in
// hyphen/underscore-separated words -- kept `null` when the key's shape does
// not even match, since a word count is meaningless for a key that failed
// to parse against the pattern at all.
function matchPattern(
  key: string,
  pattern: string,
): { shapeOk: boolean; slugWordCount: number | null } {
  const patternSegments = pattern.split('.');
  const keySegments = key.split('.');
  if (keySegments.length !== patternSegments.length) {
    return { shapeOk: false, slugWordCount: null };
  }
  let slugWordCount: number | null = null;
  for (let i = 0; i < patternSegments.length; i++) {
    const patternSegment = patternSegments[i]!;
    const keySegment = keySegments[i]!;
    if (keySegment.length === 0) return { shapeOk: false, slugWordCount: null };
    const isPlaceholder = patternSegment.startsWith('<') && patternSegment.endsWith('>');
    if (!isPlaceholder) {
      if (keySegment !== patternSegment) return { shapeOk: false, slugWordCount: null };
      continue;
    }
    if (patternSegment.slice(1, -1) === 'slug') {
      slugWordCount = keySegment.split(/[-_]+/).filter((word) => word.length > 0).length;
    }
  }
  return { shapeOk: true, slugWordCount };
}

// Isolated from checkKey so a broken or absent index degrades to
// "unavailable", never to an unhandled throw that would abort the whole
// naming check over a problem unrelated to the key's shape.
function checkSimilarity(
  text: string | undefined,
  indexPath: string | undefined,
  threshold: number,
): SimilarityCheck {
  if (text === undefined) return { requested: false };
  if (indexPath === undefined) {
    return { requested: true, available: false, reason: 'no index configured' };
  }
  if (!existsSync(indexPath)) {
    return { requested: true, available: false, reason: `index not found: ${indexPath}` };
  }
  try {
    const envelope = querySimilar(indexPath, text, threshold);
    const matches = envelope.meta.matches as SimilarMatch[];
    return { requested: true, available: true, threshold, matches };
  } catch {
    return { requested: true, available: false, reason: `index unreadable: ${indexPath}` };
  }
}

export function checkKey(options: {
  bindings: Bindings;
  key: string;
  text?: string;
  indexPath?: string;
  threshold?: number;
}): { result: KeyCheckResult; findings: Finding[] } {
  const naming = options.bindings.keyNaming;
  if (naming === null) {
    throw new InputError(
      'bindings.jsonc has no keyNaming configured -- add keyNaming.pattern and keyNaming.slugMaxWords before checking keys',
    );
  }

  const { shapeOk, slugWordCount } = matchPattern(options.key, naming.pattern);
  const slugOk = slugWordCount === null || slugWordCount <= naming.slugMaxWords;

  const findings: Finding[] = [];
  if (!shapeOk) {
    findings.push({
      rule: 'key/pattern-mismatch',
      severity: 'error',
      message: `key "${options.key}" does not match naming pattern "${naming.pattern}"`,
      key: options.key,
    });
  } else if (!slugOk) {
    findings.push({
      rule: 'key/slug-too-long',
      severity: 'error',
      message: `key "${options.key}" slug has ${slugWordCount} words, over the ${naming.slugMaxWords}-word limit`,
      key: options.key,
      data: { slugWordCount, slugMaxWords: naming.slugMaxWords },
    });
  }

  const threshold = options.threshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const similarity = checkSimilarity(options.text, options.indexPath, threshold);
  if (similarity.requested && similarity.available) {
    for (const match of similarity.matches) {
      findings.push({
        rule: 'key/near-duplicate',
        severity: 'warn',
        message: `proposed text is near-identical (score ${match.score}) to existing key "${match.key}" -- reuse it instead of adding a synonym`,
        key: options.key,
        locale: match.locale,
        data: { existingKey: match.key, score: match.score },
      });
    }
  }

  const result: KeyCheckResult = {
    key: options.key,
    pattern: naming.pattern,
    shapeOk,
    slugMaxWords: naming.slugMaxWords,
    slugWordCount,
    slugOk,
    similarity,
  };
  return { result, findings };
}
