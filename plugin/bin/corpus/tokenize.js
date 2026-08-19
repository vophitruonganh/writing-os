import { extractPlaceholders } from "./placeholder.js";
const WORD = /\p{L}[\p{L}\p{M}\p{N}]*|\p{N}+/gu;
export function tokenize(text) {
    const normalized = text.normalize('NFC');
    // Placeholder extraction (src/corpus/placeholder.ts) is the single
    // authority for both ICU and plain placeholders -- see that module's
    // header for why a second, independently maintained regex here would
    // regress into the exact bug it now exists to prevent.
    const { icu, plain, withoutPlaceholders } = extractPlaceholders(normalized);
    // Case is preserved in placeholder bodies: a variable name is an
    // identifier a locale must reproduce verbatim, so `{Count}` and `{count}`
    // must not collapse into the same token for a parity check.
    const words = withoutPlaceholders.toLowerCase().match(WORD) ?? [];
    return [...words, ...icu, ...plain];
}
export function tokenSet(text) {
    return new Set(tokenize(text));
}
