import type { Bindings } from '../config/bindings.ts';
import type { CompiledGlossary } from '../glossary/types.ts';
import type { Finding } from '../envelope.ts';

// Effective severity after config resolution. 'off' exists only here: once
// the engine resolves it, the rule's findings are dropped before a Finding
// object is ever built, so Finding.severity (envelope.ts) never has to know
// about it.
export type Severity = 'error' | 'warn' | 'off';

// One string the engine hands to every rule. Built once per `runLint` call
// from Phase A's corpus reader plus its componentType resolver, so rules
// never touch the corpus reader or the index directly.
export type LintTarget = {
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
  componentType: string | null;
};

// Placeholder markers, banned phrases, and component-type groupings that the
// content and style rules (Phase B tasks 4 and 6) read from a data pack.
// Task 2 threads an empty pack through RuleContext so the engine's shape is
// final now; Task 4 gives it a real loader backed by
// knowledge/factory/content.jsonc.
export type ContentPack = {
  placeholderMarkers: string[];
  bannedPhrases: Record<string, string[]>;
  styleGroups: Record<string, string[]>;
};

// Everything a rule needs, handed to `check` in one shot. Rules receive the
// whole corpus rather than one string at a time -- `i18n/missing-locale` and
// friends are inherently cross-record, and a single signature is simpler
// than two kinds of rule.
export type RuleContext = {
  bindings: Bindings;
  glossary: CompiledGlossary;
  targets: LintTarget[];
  content: ContentPack;
};

// `Omit<Finding, 'severity'>` alone does not block a rule from setting
// `severity` anyway -- TS has no excess-property check against a variable or
// a `Finding[]`-typed return, only against a fresh object literal assigned
// straight to the parameter. Re-adding `severity` typed `never` closes that:
// any object literal that sets it fails to compile, on a variable or a
// literal alike, because the property now exists on the target type instead
// of being absent from it.
export type RuleFinding = Omit<Finding, 'severity'> & { severity?: never };

// A rule declares its id and a default severity, and returns findings
// *without* severity -- the engine stamps that from config after the rule
// returns. This is the mechanical guarantee behind spec invariant 8: a rule
// has no field to write an `error` verdict into, so it is structurally
// incapable of promoting itself past what config allows.
export type Rule = {
  id: string;
  defaultSeverity: Severity;
  check: (ctx: RuleContext) => RuleFinding[];
};

// Config wins over the rule's own opinion; the rule's opinion is only the
// fallback when config says nothing about this id.
export function resolveSeverity(bindings: Bindings, rule: Rule): Severity {
  return bindings.lint.severity[rule.id] ?? rule.defaultSeverity;
}
