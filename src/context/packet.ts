// Assembles the scoped context packet `wos context` hands an agent: the
// glossary terms actually relevant to one component type, the voice
// charter, the matching tone entry, the char budget, and a handful of real
// corpus examples. Spec §5.2 is explicit about why this must be scoped
// rather than a dump of everything the product knows: four products' worth
// of glossary in every agent turn is not a viable token budget, and an
// agent given the whole vocabulary has no signal for which part of it
// applies to the string it is about to write.
import type { Bindings } from '../config/bindings.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import type { GlossaryTerm } from '../glossary/types.ts';
import { buildTargets } from '../lint/run.ts';
import type { LintTarget } from '../lint/types.ts';
import { tokenize } from '../corpus/tokenize.ts';
import { InputError } from '../errors.ts';
import { loadSoul, loadToneMatrix, resolveTone } from './soul.ts';
import type { ToneEntry } from './soul.ts';

export type ContextPacket = {
  product: string;
  scope: { componentType: string | null; surface: string | null; locales: string[] };
  glossary: { hash: string; terms: GlossaryTerm[] };
  soul: string;
  tone: ToneEntry | null;
  budget: number | null;
  examples: { locale: string; key: string; text: string }[];
};

export const DEFAULT_MAX_EXAMPLES = 5;

export function buildContextPacket(options: {
  bindingsPath: string;
  componentType?: string;
  surface?: string;
  all?: boolean;
  maxExamples?: number;
}): ContextPacket {
  const bindings = loadBindings(options.bindingsPath);
  const componentType = options.componentType ?? null;
  return doBuild(bindings, componentType, options.surface ?? null, options.all ?? false, options.maxExamples);
}

function doBuild(
  bindings: Bindings,
  componentType: string | null,
  surface: string | null,
  all: boolean,
  maxExamples: number | undefined,
): ContextPacket {
  if (componentType !== null && !isKnownComponentType(bindings, componentType)) {
    // A typo'd component type must not silently resolve to "nothing in
    // scope" -- that reads to a caller exactly like a correctly-scoped
    // packet for a component with no vocabulary yet, and the two cases need
    // very different responses. Checked regardless of --all: a mistyped
    // component type is still a mistake worth surfacing even when the
    // glossary output itself is unfiltered.
    throw new InputError(`unknown component type: ${componentType}`);
  }

  const glossary = compileGlossary(bindings);
  const targets = buildTargets(bindings);
  const scopedTargets = componentType === null ? [] : targets.filter((t) => t.componentType === componentType);

  return {
    product: bindings.product,
    scope: { componentType, surface, locales: bindings.locales },
    glossary: {
      hash: glossary.hash,
      terms: all ? glossary.terms : scopeTerms(glossary.terms, scopedTargets, bindings, componentType),
    },
    soul: loadSoul(bindings),
    tone: resolveTone(loadToneMatrix(bindings), componentType),
    budget: componentType === null ? null : (bindings.budgets[componentType] ?? null),
    examples: buildExamples(scopedTargets, maxExamples ?? DEFAULT_MAX_EXAMPLES),
  };
}

// Exported for src/delivery/brief.ts: a brief's `component_type` needs the
// exact same known/unknown judgment `wos context` already makes, and
// re-deriving it from componentMap/componentTags/budgets a second time would
// be the "two authorities for one value" failure this codebase treats as its
// most dangerous class of bug (see CLAUDE.md's Go rules -- the same
// principle applies here even though this is TypeScript).
export function isKnownComponentType(bindings: Bindings, componentType: string): boolean {
  // `doBuild` reads `bindings.budgets[componentType]` right after this check
  // runs, treating budgets as an authority for component types -- a type the
  // product configured a budget for (but has not yet mapped or tagged) must
  // not be rejected as a typo.
  return (
    Object.hasOwn(bindings.componentMap, componentType) ||
    Object.hasOwn(bindings.glossary.componentTags, componentType) ||
    Object.hasOwn(bindings.budgets, componentType)
  );
}

// Spec §5.2 / the plan's "Design decisions locked here": a term is in scope
// for a component type if either (a) it turns up in a corpus string already
// classified as that component, or (b) a human explicitly tagged it via
// bindings.glossary.componentTags. (a) alone can only ever lag the corpus --
// a term coined for a component with no strings yet would never appear; (b)
// alone would require every term to be tagged by hand before it could ever
// be used, defeating the point of scoping by observed usage in the first
// place. Guessing scope from the term's meaning is exactly the kind of
// domain judgment the kernel is not allowed to make (spec principle 2).
function scopeTerms(
  terms: GlossaryTerm[],
  scopedTargets: LintTarget[],
  bindings: Bindings,
  componentType: string | null,
): GlossaryTerm[] {
  if (componentType === null) return [];
  const tagged = new Set(bindings.glossary.componentTags[componentType] ?? []);
  return terms.filter((term) => tagged.has(term.id) || termUsedIn(term, scopedTargets));
}

// Mirrors term.ts's word-boundary matching by way of the shared tokenizer:
// a term's canonical or forbidden text for a target's locale must appear as
// a contiguous run of tokens in that target's text, not as a raw substring
// (which would let "sign" match inside "signature").
function termUsedIn(term: GlossaryTerm, targets: LintTarget[]): boolean {
  return targets.some((target) => {
    const candidates = [term.canonical[target.locale], ...(term.forbidden[target.locale] ?? [])].filter(
      (v): v is string => v !== undefined,
    );
    const haystack = tokenize(target.text);
    return candidates.some((phrase) => containsTokenSequence(haystack, tokenize(phrase)));
  });
}

function containsTokenSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[start + offset] !== needle[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

// `scopedTargets` carries readCorpus's (locale, file, key) sort, with locale
// as the primary key -- so a plain prefix slice draws entirely from the
// first locale whenever that locale alone has at least `maxExamples`
// strings, handing the writer agent zero examples in every other locale.
// ADR 5 / the agent instructions require each locale to be written
// natively, not translated from another locale's example, so the cap is
// allocated evenly across locales instead: up to `ceil(maxExamples /
// locale count)` from each locale's own (file, key) order, then re-sorted
// back to (locale, file, key) and trimmed to the cap so the result stays
// deterministic and every locale that has scoped strings is represented.
function buildExamples(
  scopedTargets: LintTarget[],
  maxExamples: number,
): { locale: string; key: string; text: string }[] {
  if (scopedTargets.length === 0 || maxExamples === 0) return [];

  const byLocale = new Map<string, LintTarget[]>();
  for (const target of scopedTargets) {
    const forLocale = byLocale.get(target.locale);
    if (forLocale) forLocale.push(target);
    else byLocale.set(target.locale, [target]);
  }

  const perLocale = Math.ceil(maxExamples / byLocale.size);
  const picked: LintTarget[] = [];
  for (const forLocale of byLocale.values()) {
    picked.push(...forLocale.slice(0, perLocale));
  }
  picked.sort(
    (a, b) =>
      byCodeUnit(a.locale, b.locale) || byCodeUnit(a.file, b.file) || byCodeUnit(a.key, b.key),
  );

  return picked
    .slice(0, maxExamples)
    .map((target) => ({ locale: target.locale, key: target.key, text: target.text }));
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
