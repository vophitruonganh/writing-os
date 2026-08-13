// Single authority for placeholder detection, shared by every corpus tool
// that needs one: the Phase A tokenizer (src/corpus/tokenize.ts), the
// near-duplicate/missing-variable report (src/index/report.ts), the
// i18n/missing-variable lint rule (src/lint/rules/i18n.ts), and the EN style
// rules' placeholder-stripping (src/lint/rules/style-en.ts). A second,
// independently maintained regex anywhere else is exactly the "multiple
// authorities for one value" failure -- it already happened once (this file
// used to define its own narrow `{name}`-only regex while tokenize.ts
// maintained a separate, wider, ICU-aware pair), and it made the lint rule
// disagree with the tokenizer about the same corpus in both directions: a
// false positive on ICU sub-pattern literals, and a silent miss on ICU and
// dotted placeholder names the narrow regex could not see at all.

// A plain placeholder (`{count}`, `{user-name}`, `{user.name}`). The class
// includes `.`, `-`, and `$` so dotted, kebab-case, and `$`-prefixed variable
// names stay intact as one token instead of being shredded by a word
// tokenizer.
export const PLACEHOLDER = /\{[A-Za-z0-9_.$-]+\}/g;

// The opening of an ICU MessageFormat construct: a variable name followed by
// a comma introducing its type keyword (`{count, plural, ...}`). Matched
// only at the start of a `{`-delimited span found by matchingBraceEnd below
// -- unlike a single regex with `[^}]*`, this never has to guess where the
// construct ends, so it is not fooled by nested sub-pattern braces.
const ICU_OPENING = /^\{\s*([A-Za-z0-9_.$-]+)\s*,/;

export type ExtractedPlaceholders = {
  // ICU MessageFormat variable names, each wrapped as `{name}` -- the same
  // shape a plain placeholder token takes, so callers can treat both kinds
  // uniformly instead of branching on which flavour matched.
  icu: string[];
  // Plain `{name}` placeholders found once every ICU construct has been
  // blanked out of the text.
  plain: string[];
  // `text` with every placeholder construct -- ICU first, then plain --
  // replaced by a single space.
  withoutPlaceholders: string;
};

// Extracts every placeholder in `text`, ICU and plain alike. ICU constructs
// nest a variable name, a type keyword, and arbitrary sub-pattern text
// inside one pair of braces (`{count, plural, one {# item} other {# items}}`
// has two nested sub-pattern braces before its own closing brace) --
// finding where that construct actually ends needs brace-depth tracking,
// not a single-`}` regex stop, or the text after the first sub-pattern
// leaks back out and gets misread as its own plain placeholder.
export function extractPlaceholders(text: string): ExtractedPlaceholders {
  const icu: string[] = [];
  let withoutIcu = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '{') {
      withoutIcu += text[i];
      i++;
      continue;
    }
    const opening = ICU_OPENING.exec(text.slice(i));
    const end = opening === null ? -1 : matchingBraceEnd(text, i);
    if (opening === null || end === -1) {
      // Not an ICU opening, or a stray unbalanced `{` -- copy the brace
      // through untouched rather than throwing on malformed corpus text;
      // it may still be picked up as a plain placeholder below.
      withoutIcu += text[i];
      i++;
      continue;
    }
    icu.push(`{${opening[1]!}}`);
    withoutIcu += ' ';
    i = end;
  }
  const plain = withoutIcu.match(PLACEHOLDER) ?? [];
  return { icu, plain, withoutPlaceholders: withoutIcu.replace(PLACEHOLDER, ' ') };
}

// Returns the index just past the `}` that closes the ICU construct opening
// at `text[start]` ('{'), or -1 if the braces never balance.
function matchingBraceEnd(text: string, start: number): number {
  let depth = 0;
  for (let j = start; j < text.length; j++) {
    if (text[j] === '{') depth++;
    else if (text[j] === '}') {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return -1;
}

// Every placeholder variable name referenced in `text`, ICU and plain alike,
// as the set of `{name}` tokens a parity check (i18n/missing-variable, the
// index report's own missing-variable pass) needs to compare between two
// locales.
export function placeholderNames(text: string): Set<string> {
  const { icu, plain } = extractPlaceholders(text);
  return new Set([...icu, ...plain]);
}

// `text` with every placeholder construct removed. Placeholders are not
// prose: a variable name (or an ICU sub-pattern's own wording, which the
// writer does not control the casing or phrasing of) must never be judged
// as if it were English copy.
export function stripPlaceholders(text: string): string {
  return extractPlaceholders(text).withoutPlaceholders;
}
