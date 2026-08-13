// Glossary-driven term rules: forbidden synonyms and canonical-casing drift.
// Both match against ctx.glossary's compiled terms, locale-scoped -- a term
// forbidden in vi must never fire against an en target, and vice versa.
import type { Rule, RuleContext, RuleFinding } from '../types.ts';

// Mirrors the word-shape regex the Phase A tokenizer (src/corpus/tokenize.ts)
// uses, but kept local and deliberately case-preserving: term matching needs
// each matched word's exact on-page casing to report a canonical-casing
// drift (tokenize() lowercases and throws that away), plus its span in the
// original string to extract the matched substring for the finding.
const WORD = /\p{L}[\p{L}\p{M}\p{N}]*|\p{N}+/gu;

type WordSpan = { text: string; start: number; end: number };

function wordSpans(text: string): WordSpan[] {
  return [...text.matchAll(WORD)].map((match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }));
}

// Finds `phrase` (e.g. "Sign out", "Đăng xuất") as a contiguous,
// case-insensitive sequence of words inside `text`, honouring word
// boundaries the way a tokenizer does rather than ASCII `\b` -- `\b` treats
// a Vietnamese diacritic as a non-word character and splits mid-syllable,
// which is exactly what would misfire (or silently miss) on the locale
// these rules exist for. Returns the exact substring as it appears in
// `text`, so a caller can compare its casing against `phrase`, or undefined
// if the phrase is not present as its own word sequence: "Thoátkhỏi"
// tokenizes to a single word, so it never matches a "Thoát" phrase, which is
// what keeps a forbidden term from firing inside a longer word.
function findWordPhrase(text: string, phrase: string): string | undefined {
  const needle = wordSpans(phrase).map((span) => span.text.toLowerCase());
  if (needle.length === 0) return undefined;
  const haystack = wordSpans(text);
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[start + offset]!.text.toLowerCase() !== needle[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const first = haystack[start]!;
      const last = haystack[start + needle.length - 1]!;
      return text.slice(first.start, last.end);
    }
  }
  return undefined;
}

function checkForbiddenSynonym(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    for (const term of ctx.glossary.terms) {
      // A term with no forbidden entries at all for this locale is the
      // common case, not an error -- lookup on an absent key must fall
      // through to an empty list rather than throw.
      const variants = term.forbidden[target.locale] ?? [];
      for (const variant of variants) {
        const found = findWordPhrase(target.text, variant);
        if (found === undefined) continue;
        const canonical = term.canonical[target.locale];
        findings.push({
          rule: 'term/forbidden-synonym',
          message:
            canonical === undefined
              ? `text uses forbidden term "${found}" (glossary term "${term.id}")`
              : `text uses forbidden term "${found}" -- use canonical "${canonical}" instead`,
          file: target.file,
          key: target.key,
          locale: target.locale,
          data: { term: term.id, forbidden: found, canonical: canonical ?? null },
        });
      }
    }
  }
  return findings;
}

function checkCanonicalCasing(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    for (const term of ctx.glossary.terms) {
      const canonical = term.canonical[target.locale];
      if (canonical === undefined) continue;
      const found = findWordPhrase(target.text, canonical);
      // Absent entirely, or present with the exact casing already -- either
      // way there is nothing to flag.
      if (found === undefined || found === canonical) continue;
      findings.push({
        rule: 'term/canonical-casing',
        message: `text contains canonical term "${canonical}" as "${found}" -- casing does not match`,
        file: target.file,
        key: target.key,
        locale: target.locale,
        data: { term: term.id, canonical, found },
      });
    }
  }
  return findings;
}

export const forbiddenSynonymRule: Rule = {
  id: 'term/forbidden-synonym',
  defaultSeverity: 'error',
  check: checkForbiddenSynonym,
};

export const canonicalCasingRule: Rule = {
  id: 'term/canonical-casing',
  defaultSeverity: 'warn',
  check: checkCanonicalCasing,
};
