import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { InputError } from '../errors.ts';
import { parseJsonc } from '../config/jsonc.ts';
import type { CompiledGlossary, GlossaryLayerTerm, GlossaryTerm } from './types.ts';

// Resolves bindings.glossary.layers into one flat, sorted term table. Later
// layers win field-by-field over earlier ones (see mergeTerm) rather than
// replacing whole terms, so a product layer can override just canonical.vi
// of a factory term while inheriting everything else.
export function compileGlossary(bindings: Bindings): CompiledGlossary {
  const byId = new Map<string, GlossaryTerm>();
  for (const layer of bindings.glossary.layers) {
    for (const incoming of readLayer(bindings.root, layer)) {
      byId.set(incoming.id, mergeTerm(byId.get(incoming.id), incoming, layer));
    }
  }
  const terms = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    terms,
    layers: [...bindings.glossary.layers],
    hash: glossaryHash(terms),
  };
}

// Reads and validates one layer file. Validation happens here, per layer, so
// a duplicate id is only an error *within* a single file — the whole point
// of layering is that the same id may legitimately reappear across layers.
function readLayer(root: string, layer: string): GlossaryLayerTerm[] {
  let raw: string;
  try {
    raw = readFileSync(join(root, layer), 'utf8');
  } catch {
    throw new InputError(`glossary layer not found: ${layer}`);
  }
  const parsed = parseJsonc<unknown>(raw, layer);
  if (!Array.isArray(parsed)) {
    throw new InputError(`${layer}: glossary layer must be an array of terms`);
  }
  const seenInLayer = new Set<string>();
  parsed.forEach((entry, i) => {
    // A structurally wrong entry (null, an array, a string) must name the
    // file and index instead of escaping as a raw TypeError the moment
    // something below reads `.id` off it.
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new InputError(`${layer}: glossary layer entry ${i} must be an object`);
    }
    const term = entry as GlossaryLayerTerm;
    if (typeof term.id !== 'string' || term.id.length === 0) {
      throw new InputError(`${layer}: glossary term id must be a non-empty string`);
    }
    if (seenInLayer.has(term.id)) {
      throw new InputError(`${layer}: duplicate glossary term id within one layer: ${term.id}`);
    }
    seenInLayer.add(term.id);
    // A misspelled field (`"forbiden"` for `"forbidden"`) must not compile
    // silently to a term with that section empty -- the same "a typo must
    // not look like an empty layer" failure the missing-layer-path guard
    // above already exists to prevent, one level down. An empty section is
    // legitimate when the field is simply omitted; it is never legitimate
    // when the field is present under the wrong name.
    for (const field of Object.keys(term)) {
      if (!KNOWN_TERM_FIELDS.has(field)) {
        throw new InputError(`${layer}: ${term.id} has unrecognised field "${field}"`);
      }
    }
    validateLocaleMap(layer, term.id, 'canonical', term.canonical);
    validateLocaleListMap(layer, term.id, 'forbidden', term.forbidden);
    if (term.note !== undefined && typeof term.note !== 'string') {
      throw new InputError(`${layer}: ${term.id}.note must be a string`);
    }
  });
  return parsed as GlossaryLayerTerm[];
}

const KNOWN_TERM_FIELDS = new Set(['id', 'canonical', 'forbidden', 'note']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// `canonical` is authored as a locale -> string map. Anything else (a bare
// string, an array) compiles into per-character garbage today because the
// merge step spreads it as if it were already validated -- see mergeTerm.
function validateLocaleMap(layer: string, termId: string, field: string, value: unknown): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    throw new InputError(`${layer}: ${termId}.${field} must be an object of locale -> string`);
  }
  for (const [locale, text] of Object.entries(value)) {
    if (typeof text !== 'string' || text.length === 0) {
      throw new InputError(`${layer}: ${termId}.${field}.${locale} must be a non-empty string`);
    }
  }
}

// `forbidden` is authored as a locale -> string[] map. A bare string here
// spreads character-by-character into the compiled table (mergeTerm does
// `[...incoming.forbidden![locale]!]`), which then flags every string
// containing one of those characters.
function validateLocaleListMap(layer: string, termId: string, field: string, value: unknown): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    throw new InputError(`${layer}: ${termId}.${field} must be an object of locale -> string[]`);
  }
  for (const [locale, list] of Object.entries(value)) {
    if (!Array.isArray(list) || list.some((item) => typeof item !== 'string' || item.length === 0)) {
      throw new InputError(`${layer}: ${termId}.${field}.${locale} must be an array of non-empty strings`);
    }
  }
}

// Field-by-field merge, written out because the provenance bookkeeping is
// where this goes wrong: every field a layer supplies gets its own
// provenance entry, independent of whether the term itself is new.
function mergeTerm(base: GlossaryTerm | undefined, incoming: GlossaryLayerTerm, layer: string): GlossaryTerm {
  const merged: GlossaryTerm = base ?? {
    id: incoming.id,
    canonical: {},
    forbidden: {},
    note: '',
    provenance: {},
  };
  for (const locale of Object.keys(incoming.canonical ?? {}).sort()) {
    // NFC-normalise here, at the one place every term value enters the
    // compiled table, so term.ts's plain toLowerCase() comparisons -- run
    // against target.text, which src/lint/run.ts already NFC-normalises --
    // always compare like-for-like. Without this, a glossary authored (or
    // round-tripped through a filesystem/editor that decomposes) in NFD
    // silently never matches NFC corpus text: same characters, different
    // code points, term/forbidden-synonym and term/canonical-casing both
    // stay quiet on a term that is actually in violation.
    merged.canonical[locale] = incoming.canonical![locale]!.normalize('NFC');
    merged.provenance[`canonical.${locale}`] = layer;
  }
  for (const locale of Object.keys(incoming.forbidden ?? {}).sort()) {
    // Replace, not union: a later layer must be able to un-forbid a term its
    // upstream forbade, or a shared glossary becomes something teams route
    // around instead of override.
    merged.forbidden[locale] = [...incoming.forbidden![locale]!]
      .map((variant) => variant.normalize('NFC'))
      .sort();
    merged.provenance[`forbidden.${locale}`] = layer;
  }
  if (incoming.note !== undefined) {
    merged.note = incoming.note;
    merged.provenance.note = layer;
  }
  return merged;
}

function sortedEntries<T>(map: Record<string, T>): [string, T][] {
  return Object.keys(map)
    .sort()
    .map((key) => [key, map[key]!]);
}

// Hashes semantic content only. `note` and `provenance` are excluded so that
// editing a comment, or changing which layer a value came from, does not
// invalidate a contract that pinned this hash.
export function glossaryHash(terms: GlossaryTerm[]): string {
  const semantic = terms.map((t) => ({
    id: t.id,
    canonical: sortedEntries(t.canonical),
    forbidden: sortedEntries(t.forbidden),
  }));
  return 'sha256:' + createHash('sha256').update(JSON.stringify(semantic)).digest('hex');
}
