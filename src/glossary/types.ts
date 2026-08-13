// A glossary is compiled from an ordered list of JSONC "layers": each layer
// is a flat array of term overrides, later layers winning field-by-field
// over earlier ones. See compile.ts for the merge and hashing rules.

export type LocaleMap = Record<string, string>;
export type LocaleListMap = Record<string, string[]>;

// Shape of a single term as authored inside one layer file. Every field but
// `id` is optional: a layer only needs to declare what it wants to add or
// override, not restate the whole term.
export type GlossaryLayerTerm = {
  id: string;
  canonical?: LocaleMap;
  forbidden?: LocaleListMap;
  note?: string;
};

// Shape of a term after all configured layers have been merged. Every field
// is present (defaulting to empty), and `provenance` records which layer
// supplied each individual field so a reviewer can trace an override back to
// its source.
export type GlossaryTerm = {
  id: string;
  canonical: LocaleMap;
  forbidden: LocaleListMap;
  note: string;
  provenance: Record<string, string>; // e.g. "canonical.vi" -> layer path
};

export type CompiledGlossary = {
  terms: GlossaryTerm[]; // sorted by id
  layers: string[]; // in application order, general first
  hash: string; // "sha256:..." over terms without provenance or note
};
