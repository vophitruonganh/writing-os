import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { InputError } from '../errors.ts';
import { parseJsonc } from './jsonc.ts';
import type { Severity } from '../lint/types.ts';

export type I18nSource = { path: string; format: 'flat-json' | 'nested-json' };

// `componentTags` is the "explicit tag" half of context-packet scoping
// (src/context/packet.ts): a term id listed here for a component type is in
// scope for that component even if the corpus has not used it yet -- a term
// coined for a component that has no strings written against it yet must
// still reach the writer. Usage-based scoping alone can only ever lag the
// corpus. Lives here rather than on the glossary term itself (glossary/
// types.ts, glossary/compile.ts) because Task 1 does not touch either file.
export type GlossarySection = { layers: string[]; componentTags: Record<string, string[]> };

// A single content pack path (placeholder markers, banned phrases, style
// groups -- see src/lint/types.ts's ContentPack), relative to `root`. Unlike
// glossary.layers this is not layered: Phase B ships one factory pack and
// leaves layering content packs to whichever later phase actually needs it.
// `null` means "no pack configured" -- the content rules then see an empty
// pack and simply never fire, rather than the loader inventing a default
// path a product never asked for.
export type ContentSection = { pack: string | null };

// Placeholder names (bare, without braces) that a given locale may legitimately
// omit even when another locale carries them. `{plural}` is the motivating
// case: English inflects with it, Vietnamese does not mark number at all, so
// `i18n/missing-variable` fired at `error` on eight correct strings the first
// time it saw a real corpus. Which languages inflect is a domain fact, so it
// is declared here rather than known by `src/`.
export type PlaceholderSection = { optionalIn: Record<string, string[]> };

// Per-rule severity overrides. Only the *shape* is validated here (an
// object of rule id -> one of the three severities) -- checking that each
// id actually names a known rule needs the active rule set (the real
// registry, or a test-injected one), which this generic config loader does
// not have. `runLint` (src/lint/run.ts) does that check once it knows which
// rules it is about to run.
export type LintSection = { severity: Record<string, Severity> };

// Spec §7's `key_naming`: the convention a proposed i18n key must follow
// (src/delivery/keys.ts), so every writer and agent invents the same shape
// instead of each picking its own. `null` means "not configured yet" --
// same absent-until-ratified contract as `soul`/`toneMatrix` above -- and
// `wos key check` refuses to run against a product that has not set this,
// rather than silently accepting anything.
export type KeyNaming = { pattern: string; slugMaxWords: number };

export type Bindings = {
  product: string;
  locales: string[];
  i18n: I18nSource[];
  componentMap: Record<string, string>;
  budgets: Record<string, number>;
  glossary: GlossarySection;
  lint: LintSection;
  content: ContentSection;
  placeholders: PlaceholderSection;
  // Both relative to `root`, both optional, absent meaning "not written yet"
  // rather than an error -- a product adopting the tool mid-flight must get
  // a useful context packet (empty charter, null tone) before it has
  // ratified a voice charter, the same way content.pack already tolerates
  // "no pack configured" instead of forcing every product to have one on
  // day one.
  soul: string | null;
  toneMatrix: string | null;
  // Spec §7's `evidence_ref_patterns`: regex sources an `evidence_refs` entry
  // (src/delivery/brief.ts) may match instead of resolving as a file --
  // tickets in an external tracker have no path in the repo to point at.
  // Declared here, not hardcoded in the validator, because which ticket
  // system a product uses is exactly the kind of domain-specific fact
  // bindings.jsonc exists to carry instead of src/.
  evidenceRefPatterns: string[];
  keyNaming: KeyNaming | null;
  // Spec §7.1's `writing/memory.jsonl`: relative to `root`, read by
  // `wos delivery validate` (src/delivery/ledger.ts) to decide where to
  // append a receipt. `null` means "no ledger configured" -- same
  // absent-until-adopted contract as `soul`/`toneMatrix` above -- and the
  // ledger writer treats that as nothing to do, not an error, so a product
  // that has not opted into `/copy-why` (Phase F2) yet is not forced to.
  ledger: string | null;
  root: string;
};

const FORMATS = new Set(['flat-json', 'nested-json']);

export function loadBindings(path: string): Bindings {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new InputError(`cannot read bindings file: ${path}`);
  }
  const parsed = parseJsonc<Record<string, unknown>>(raw, path);

  const product = parsed.product;
  if (typeof product !== 'string' || product.length === 0) {
    throw new InputError(`${path}: product must be a non-empty string`);
  }

  const locales = parsed.locales;
  if (!Array.isArray(locales) || locales.length === 0 || locales.some((l) => typeof l !== 'string')) {
    throw new InputError(`${path}: locales must be a non-empty array of strings`);
  }

  const sources = parsed.i18n;
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new InputError(`${path}: i18n must be a non-empty array`);
  }
  const i18n: I18nSource[] = sources.map((entry, i) => {
    const item = entry as Record<string, unknown>;
    if (typeof item.path !== 'string' || item.path.length === 0) {
      throw new InputError(`${path}: i18n[${i}].path must be a non-empty string`);
    }
    if (typeof item.format !== 'string' || !FORMATS.has(item.format)) {
      throw new InputError(`${path}: i18n[${i}].format must be flat-json or nested-json`);
    }
    return { path: item.path, format: item.format as I18nSource['format'] };
  });

  return {
    product,
    locales: [...(locales as string[])].sort(),
    i18n,
    componentMap: asStringRecord(parsed.componentMap, path, 'componentMap'),
    budgets: asNumberRecord(parsed.budgets, path, 'budgets'),
    glossary: asGlossarySection(parsed.glossary, path),
    lint: asLintSection(parsed.lint, path),
    content: asContentSection(parsed.content, path),
    placeholders: asPlaceholderSection(parsed.placeholders, path),
    soul: asOptionalPath(parsed.soul, path, 'soul'),
    toneMatrix: asOptionalPath(parsed.toneMatrix, path, 'toneMatrix'),
    evidenceRefPatterns: asStringArray(parsed.evidenceRefPatterns, path, 'evidenceRefPatterns'),
    keyNaming: asKeyNaming(parsed.keyNaming, path),
    ledger: asOptionalPath(parsed.ledger, path, 'ledger'),
    root: dirname(dirname(path)),
  };
}

// Shared by `soul` and `toneMatrix`: a path relative to `root`, or absent.
// Mirrors asContentSection's pack field -- same "undefined/null means not
// configured, anything else must be a real path" contract.
function asOptionalPath(value: unknown, path: string, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length === 0) {
    throw new InputError(`${path}: ${field} must be a non-empty string`);
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asStringRecord(value: unknown, path: string, field: string): Record<string, string> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: ${field} must be an object`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      throw new InputError(`${path}: ${field}.${key} must be a string`);
    }
  }
  return value as Record<string, string>;
}

function asGlossarySection(value: unknown, path: string): GlossarySection {
  if (value === undefined) return { layers: [], componentTags: {} };
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: glossary must be an object`);
  }
  const layers = value.layers;
  const parsedLayers: string[] = [];
  if (layers !== undefined) {
    if (!Array.isArray(layers) || layers.some((l) => typeof l !== 'string' || l.length === 0)) {
      throw new InputError(`${path}: glossary.layers must be an array of non-empty strings`);
    }
    parsedLayers.push(...(layers as string[]));
  }
  return { layers: parsedLayers, componentTags: asComponentTags(value.componentTags, path) };
}

function asComponentTags(value: unknown, path: string): Record<string, string[]> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: glossary.componentTags must be an object`);
  }
  const result: Record<string, string[]> = {};
  for (const [componentType, ids] of Object.entries(value)) {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || id.length === 0)) {
      throw new InputError(
        `${path}: glossary.componentTags.${componentType} must be an array of non-empty strings`,
      );
    }
    result[componentType] = [...(ids as string[])];
  }
  return result;
}

const SEVERITIES = new Set<string>(['error', 'warn', 'off']);

function asLintSection(value: unknown, path: string): LintSection {
  if (value === undefined) return { severity: {} };
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: lint must be an object`);
  }
  const severity = value.severity;
  if (severity === undefined) return { severity: {} };
  if (!isPlainObject(severity)) {
    throw new InputError(`${path}: lint.severity must be an object`);
  }
  for (const [ruleId, level] of Object.entries(severity)) {
    if (typeof level !== 'string' || !SEVERITIES.has(level)) {
      throw new InputError(`${path}: lint.severity.${ruleId} must be one of error, warn, off`);
    }
  }
  return { severity: severity as Record<string, Severity> };
}

function asPlaceholderSection(value: unknown, path: string): PlaceholderSection {
  if (value === undefined || value === null) return { optionalIn: {} };
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: placeholders must be an object`);
  }
  const raw = (value as Record<string, unknown>).optionalIn;
  if (raw === undefined || raw === null) return { optionalIn: {} };
  if (!isPlainObject(raw)) {
    throw new InputError(`${path}: placeholders.optionalIn must be an object`);
  }
  const optionalIn: Record<string, string[]> = {};
  for (const locale of Object.keys(raw as Record<string, unknown>).sort()) {
    const names = (raw as Record<string, unknown>)[locale];
    if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || n.length === 0)) {
      throw new InputError(
        `${path}: placeholders.optionalIn.${locale} must be an array of non-empty placeholder names`,
      );
    }
    optionalIn[locale] = [...(names as string[])].sort();
  }
  return { optionalIn };
}

function asContentSection(value: unknown, path: string): ContentSection {
  if (value === undefined) return { pack: null };
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: content must be an object`);
  }
  const pack = value.pack;
  if (pack === undefined || pack === null) return { pack: null };
  if (typeof pack !== 'string' || pack.length === 0) {
    throw new InputError(`${path}: content.pack must be a non-empty string`);
  }
  return { pack };
}

function asKeyNaming(value: unknown, path: string): KeyNaming | null {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: keyNaming must be an object`);
  }
  const pattern = value.pattern;
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new InputError(`${path}: keyNaming.pattern must be a non-empty string`);
  }
  const slugMaxWords = value.slugMaxWords;
  if (typeof slugMaxWords !== 'number' || !Number.isInteger(slugMaxWords) || slugMaxWords <= 0) {
    throw new InputError(`${path}: keyNaming.slugMaxWords must be a positive integer`);
  }
  return { pattern, slugMaxWords };
}

function asStringArray(value: unknown, path: string, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.length === 0)) {
    throw new InputError(`${path}: ${field} must be an array of non-empty strings`);
  }
  return [...(value as string[])];
}

function asNumberRecord(value: unknown, path: string, field: string): Record<string, number> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: ${field} must be an object`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      throw new InputError(`${path}: ${field}.${key} must be a number`);
    }
  }
  return value as Record<string, number>;
}
