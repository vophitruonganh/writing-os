import type { Bindings } from '../config/bindings.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import { readCorpus } from '../corpus/reader.ts';
import { resolveComponentType } from '../index/schema.ts';
import type { Envelope, Finding } from '../envelope.ts';
import { makeEnvelope } from '../envelope.ts';
import { InputError } from '../errors.ts';
import { REGISTRY } from './registry.ts';
import { loadContentPack } from './rules/content.ts';
import type { LintTarget, Rule, RuleContext } from './types.ts';
import { resolveSeverity } from './types.ts';
import { applyBaseline, loadBaseline } from './baseline.ts';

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
}): { envelope: Envelope; errorCount: number; warnCount: number; targets: LintTarget[] } {
  const bindings = loadBindings(options.bindingsPath);
  const rules = options.rules ?? REGISTRY;
  rejectUnknownRuleIds(bindings, rules);

  const glossary = compileGlossary(bindings);
  const targets = buildTargets(bindings);
  const content = loadContentPack(bindings);
  const ctx: RuleContext = { bindings, glossary, targets, content };

  const findings: Finding[] = [];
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
    }
  }
  findings.sort(compareFindings);

  // Baseline ratchet (spec §4.6): a dirty corpus adopts the gate
  // incrementally by suppressing findings it already knew about at the time
  // the baseline was written. Filtering here, after severities are stamped
  // and before counts are derived, is what makes `errorCount` reflect only
  // survivors -- a full baseline over a dirty corpus must gate green.
  const baselinePath = options.baselinePath ?? null;
  const survivors =
    baselinePath === null ? findings : applyBaseline(findings, loadBaseline(baselinePath), targets);

  let errorCount = 0;
  let warnCount = 0;
  for (const finding of survivors) {
    if (finding.severity === 'error') errorCount++;
    else if (finding.severity === 'warn') warnCount++;
  }

  const envelope = makeEnvelope('lint', survivors, {
    product: bindings.product,
    strings: targets.length,
    rules: rules.length,
    errorCount,
    warnCount,
    glossaryHash: glossary.hash,
    baseline: baselinePath,
  });

  return { envelope, errorCount, warnCount, targets };
}
