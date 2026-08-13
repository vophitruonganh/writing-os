import { relative, resolve } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import { readCorpus } from '../corpus/reader.ts';
import { expandPattern, substituteLocale } from '../corpus/glob.ts';
import { resolveComponentType } from '../index/schema.ts';
import type { Envelope, Finding } from '../envelope.ts';
import { makeEnvelope } from '../envelope.ts';
import { InputError } from '../errors.ts';
import { REGISTRY } from './registry.ts';
import { loadContentPack } from './rules/content.ts';
import type { LintTarget, Rule, RuleContext } from './types.ts';
import { resolveSeverity } from './types.ts';
import { applyBaseline, loadBaseline } from './baseline.ts';

// Exported so src/context/packet.ts can build the same LintTarget[] shape
// (NFC-normalised text, resolved componentType) without duplicating this
// logic or re-implementing componentType resolution against a second copy of
// the corpus -- two independently maintained builders is exactly the
// "multiple authorities for one value" failure mode this repo avoids
// everywhere else.
export function buildTargets(bindings: Bindings): LintTarget[] {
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

// A `--file` that resolves to nothing in the corpus (typo'd, wrongly
// rooted, or pointing outside the product's i18n globs entirely) must not
// silently filter every finding away and report a clean run -- that is the
// same silent-success class the unknown-`--component-type` guard exists to
// prevent, on the sibling flag. Matched against the actual i18n source
// globs (not just "does any target carry this file") so a real i18n file
// that happens to have zero strings today is still accepted.
function isI18nFile(bindings: Bindings, wanted: string): boolean {
  return bindings.i18n.some((source) =>
    bindings.locales.some((locale) => {
      const pattern = substituteLocale(source.path, locale);
      return expandPattern(bindings.root, pattern).some(
        (absolute) => relative(bindings.root, absolute) === wanted,
      );
    }),
  );
}

// `--file` filters the finished finding set, not the corpus that produced
// it (see the plan's "Design decisions locked here": cross-record rules like
// i18n/missing-locale need every locale's file to be correct, so filtering
// the corpus down to one file first would just break them). A finding that
// carries its own `file` is matched directly; one that does not (missing-
// locale's finding lives on the locale that lacks the key, not the file that
// has it) is attributed to a file by asking whether any target record for
// its `key` lives there -- that is how a missing-VI finding still surfaces
// when a developer is editing the EN file that defines the key.
function filterByFile(
  findings: Finding[],
  targets: LintTarget[],
  bindings: Bindings,
  filePath: string,
): Finding[] {
  const wanted = relative(bindings.root, resolve(filePath));
  if (!isI18nFile(bindings, wanted)) {
    throw new InputError(`--file is not an i18n source file: ${filePath}`);
  }
  const keysInFile = new Set(
    targets.filter((target) => target.file === wanted).map((target) => target.key),
  );
  return findings.filter((finding) => {
    if (finding.file !== undefined) return finding.file === wanted;
    return finding.key !== undefined && keysInFile.has(finding.key);
  });
}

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
  // Reports findings for one file only -- see filterByFile above for why
  // this is a post-filter, not a narrower corpus read.
  filePath?: string;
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

  const scoped =
    options.filePath === undefined
      ? survivors
      : filterByFile(survivors, targets, bindings, options.filePath);

  let errorCount = 0;
  let warnCount = 0;
  for (const finding of scoped) {
    if (finding.severity === 'error') errorCount++;
    else if (finding.severity === 'warn') warnCount++;
  }

  const envelope = makeEnvelope('lint', scoped, {
    product: bindings.product,
    strings: targets.length,
    rules: rules.length,
    errorCount,
    warnCount,
    glossaryHash: glossary.hash,
    baseline: baselinePath,
    file: options.filePath ?? null,
  });

  return { envelope, errorCount, warnCount, targets };
}
