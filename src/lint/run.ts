import type { Bindings } from '../config/bindings.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import { readCorpus } from '../corpus/reader.ts';
import { resolveComponentType } from '../index/schema.ts';
import type { Envelope, Finding } from '../envelope.ts';
import { makeEnvelope } from '../envelope.ts';
import { InputError } from '../errors.ts';
import { REGISTRY } from './registry.ts';
import type { ContentPack, LintTarget, Rule, RuleContext } from './types.ts';
import { resolveSeverity } from './types.ts';

// No rule shipped by Task 2 reads the content pack; it exists so
// RuleContext's shape is final now. Task 4 replaces this with a loader over
// knowledge/factory/content.jsonc (via a bindings-configured path).
const EMPTY_CONTENT_PACK: ContentPack = {
  placeholderMarkers: [],
  bannedPhrases: {},
  styleGroups: {},
};

function buildTargets(bindings: Bindings): LintTarget[] {
  return readCorpus(bindings).map((record) => {
    // NFC-normalise here, at the one place every rule reads text from, so
    // no rule can reintroduce the char_len-on-unnormalised-text bug that
    // already bit index/build.ts once (spec §4.7).
    const text = record.text.normalize('NFC');
    return {
      product: record.product,
      locale: record.locale,
      file: record.file,
      key: record.key,
      text,
      componentType: resolveComponentType(bindings.componentMap, record.key),
    };
  });
}

// `bindings.lint.severity` is only shape-checked at load time (bindings.ts
// does not know which rules exist). Here we know the actual rule set --
// either the real registry or a test-injected one -- so this is where a
// typo'd rule id gets caught instead of silently leaving that rule at its
// default severity.
function rejectUnknownRuleIds(bindings: Bindings, rules: Rule[]): void {
  const knownIds = new Set(rules.map((rule) => rule.id));
  for (const ruleId of Object.keys(bindings.lint.severity)) {
    if (!knownIds.has(ruleId)) {
      throw new InputError(`unknown rule id in lint.severity: ${ruleId}`);
    }
  }
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// (file, key, locale, rule) -- stable regardless of rule return order or
// registry order, so a rerun over the same corpus is byte-identical.
function compareFindings(a: Finding, b: Finding): number {
  return (
    byCodeUnit(a.file ?? '', b.file ?? '') ||
    byCodeUnit(a.key ?? '', b.key ?? '') ||
    byCodeUnit(a.locale ?? '', b.locale ?? '') ||
    byCodeUnit(a.rule, b.rule)
  );
}

export function runLint(options: {
  bindingsPath: string;
  baselinePath?: string;
  // Test-only escape hatch: lets tests exercise engine mechanics (severity
  // resolution, sorting, off-handling) against a private rule set instead
  // of the real, corpus-calibrated registry.
  rules?: Rule[];
}): { envelope: Envelope; errorCount: number; warnCount: number } {
  const bindings = loadBindings(options.bindingsPath);
  const rules = options.rules ?? REGISTRY;
  rejectUnknownRuleIds(bindings, rules);

  const glossary = compileGlossary(bindings);
  const targets = buildTargets(bindings);
  const ctx: RuleContext = { bindings, glossary, targets, content: EMPTY_CONTENT_PACK };

  const findings: Finding[] = [];
  let errorCount = 0;
  let warnCount = 0;
  for (const rule of rules) {
    const severity = resolveSeverity(bindings, rule);
    const raw = rule.check(ctx);
    if (severity === 'off') {
      // The rule still runs -- 'off' only means its output never reaches
      // the envelope. A rule that silently never executes would be
      // impossible to tell apart from a mis-registered one.
      continue;
    }
    for (const finding of raw) {
      findings.push({ ...finding, severity });
      if (severity === 'error') errorCount++;
      else warnCount++;
    }
  }
  findings.sort(compareFindings);

  // Task 7 (baseline ratchet) adds src/lint/baseline.ts and filters
  // `findings` against it here, recomputing errorCount/warnCount from the
  // survivors. Task 2 only threads the configured path into meta so the
  // envelope shape -- and the `wos lint --baseline <path>` CLI surface --
  // are already stable when that module lands.
  const envelope = makeEnvelope('lint', findings, {
    product: bindings.product,
    strings: targets.length,
    rules: rules.length,
    errorCount,
    warnCount,
    glossaryHash: glossary.hash,
    baseline: options.baselinePath ?? null,
  });

  return { envelope, errorCount, warnCount };
}
