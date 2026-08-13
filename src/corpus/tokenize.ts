const PLACEHOLDER = /\{[a-zA-Z0-9_]+\}/g;
const WORD = /\p{L}[\p{L}\p{M}\p{N}]*|\p{N}+/gu;

export function tokenize(text: string): string[] {
  const normalized = text.normalize('NFC');
  const placeholders = (normalized.match(PLACEHOLDER) ?? []).map((p) => p.toLowerCase());
  const words = normalized.replace(PLACEHOLDER, ' ').toLowerCase().match(WORD) ?? [];
  return [...words, ...placeholders];
}

export function tokenSet(text: string): Set<string> {
  return new Set(tokenize(text));
}
