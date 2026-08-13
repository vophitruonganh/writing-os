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
  for (const entry of parsed) {
    const term = entry as GlossaryLayerTerm;
    if (typeof term.id !== 'string' || term.id.length === 0) {
      throw new InputError(`${layer}: glossary term id must be a non-empty string`);
    }
    if (seenInLayer.has(term.id)) {
      throw new InputError(`${layer}: duplicate glossary term id within one layer: ${term.id}`);
    }
    seenInLayer.add(term.id);
  }
  return parsed as GlossaryLayerTerm[];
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
    merged.canonical[locale] = incoming.canonical![locale]!;
    merged.provenance[`canonical.${locale}`] = layer;
  }
  for (const locale of Object.keys(incoming.forbidden ?? {}).sort()) {
    // Replace, not union: a later layer must be able to un-forbid a term its
    // upstream forbade, or a shared glossary becomes something teams route
    // around instead of override.
    merged.forbidden[locale] = [...incoming.forbidden![locale]!].sort();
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
