// ICU MessageFormat placeholders (`{count, plural, one {# item} other {# items}}`)
// nest a variable name, a type keyword, and arbitrary sub-pattern text inside
// one pair of braces. Matched first so only the variable name is emitted,
// not the whole construct or its inner literal braces.
const ICU_PLACEHOLDER = /\{\s*([A-Za-z0-9_.$-]+)\s*,[^}]*\}/g;
// Plain placeholders (`{count}`, `{user-name}`). The class includes `.`,
// `-`, and `$` so dotted, kebab-case, and `$`-prefixed variable names stay
// intact as one token instead of being shredded by the word tokenizer.
const PLACEHOLDER = /\{[A-Za-z0-9_.$-]+\}/g;
const WORD = /\p{L}[\p{L}\p{M}\p{N}]*|\p{N}+/gu;

export function tokenize(text: string): string[] {
  const normalized = text.normalize('NFC');
  const icuNames = [...normalized.matchAll(ICU_PLACEHOLDER)].map((m) => `{${m[1]}}`);
  const withoutIcu = normalized.replace(ICU_PLACEHOLDER, ' ');
  const placeholders = withoutIcu.match(PLACEHOLDER) ?? [];
  // Case is preserved in placeholder bodies: a variable name is an
  // identifier a locale must reproduce verbatim, so `{Count}` and `{count}`
  // must not collapse into the same token for a parity check.
  const words = withoutIcu.replace(PLACEHOLDER, ' ').toLowerCase().match(WORD) ?? [];
  return [...words, ...icuNames, ...placeholders];
}

export function tokenSet(text: string): Set<string> {
  return new Set(tokenize(text));
}
