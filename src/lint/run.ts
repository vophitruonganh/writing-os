import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import { readCorpus } from '../corpus/reader.ts';
import { expandPattern, substituteLocale } from '../corpus/glob.ts';
import { resolveComponentType } from '../index/schema.ts';
import type { Envelope, Finding } from '../envelope.ts';
import { makeEnvelope } from '../envelope.ts';
import { InputError } from '../errors.ts';
import { validateBrief } from '../delivery/brief.ts';
import type { RunStatus } from '../delivery/run.ts';
import { assertBindingsMatchesRun, assertBriefMatchesRun, manifestCandidateHashes, runStatus, writeOwned } from '../delivery/run.ts';
import { listSubmittedCandidates } from '../delivery/budget.ts';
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

// Shared by both the corpus-mode engine (runLint) and the run-mode engine
// (runLintForRun, below): stamp each rule's findings with the severity
// config resolves for it, drop anything resolved to 'off', then sort so
// output order never depends on rule return order or registry order.
function executeRules(ctx: RuleContext, rules: Rule[]): Finding[] {
  const findings: Finding[] = [];
  for (const rule of rules) {
    const severity = resolveSeverity(ctx.bindings, rule);
    const raw = rule.check(ctx);
    if (severity === 'off') {
      // The rule still runs -- see runLint's identical comment below for why
      // a rule silently never executing must not be indistinguishable from
      // one correctly turned off.
      continue;
    }
    for (const finding of raw) {
      findings.push({ ...finding, severity });
    }
  }
  findings.sort(compareFindings);
  return findings;
}

function countBySeverity(findings: Finding[]): { errorCount: number; warnCount: number } {
  let errorCount = 0;
  let warnCount = 0;
  for (const finding of findings) {
    if (finding.severity === 'error') errorCount++;
    else if (finding.severity === 'warn') warnCount++;
  }
  return { errorCount, warnCount };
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

  const findings = executeRules(ctx, rules);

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

  const { errorCount, warnCount } = countBySeverity(scoped);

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

// i18n/missing-locale groups findings by `target.key`, assuming the same key
// denotes the same content across locales -- true for a real i18n key, false
// for a submitted candidate: submit.ts (Task 3) gives each candidate a
// locale-embedded id (`en-1`, `vi-1`, ...), so every key belongs to exactly
// one locale by construction and the rule would report every single
// candidate as missing in every other configured locale. The question that
// rule exists to answer for a run -- does every contract locale have a
// candidate at all -- is spec §4.5's own verdict row, answered directly by
// scanning `candidates/` (Task 5), not by running this rule against drafts
// that were never meant to line up 1:1 across locale. Exported because
// lintAdhocText (below) shares the exact same reasoning for a single ad hoc
// string: one string is, by construction, its own single-locale island.
export const RUN_RULES = REGISTRY.filter((rule) => rule.id !== 'i18n/missing-locale');

const LINT_ROUND_FILE = /^(\d{3})\.json$/;

// The repair-round count spec §4.5 requires is the number of files actually
// on disk under `lint/`, never a counter threaded through the call --
// counting the directory is what makes the number impossible to fake by
// lying about how many rounds already ran.
function nextLintRound(dir: string): number {
  const lintDir = join(dir, 'lint');
  if (!existsSync(lintDir)) return 0;
  return readdirSync(lintDir).filter((name) => LINT_ROUND_FILE.test(name)).length;
}

function buildTargetsFromRunCandidates(dir: string, product: string, componentType: string): LintTarget[] {
  const candidates = listSubmittedCandidates(dir);
  // A round written over zero candidates would report a trivial pass --
  // indistinguishable, to a later reader, from a round that genuinely
  // checked something. Refusing to write it is what keeps "nothing
  // submitted yet" from reading as "linted clean".
  if (candidates.length === 0) {
    throw new InputError(`run has no submitted candidates to lint: ${dir}`);
  }
  return candidates.map((candidate) => ({
    product,
    locale: candidate.locale,
    file: `candidates/${candidate.locale}.json`,
    key: candidate.id,
    text: candidate.text.normalize('NFC'),
    componentType,
  }));
}

// A run whose manifest already fails to verify must not accept new lint
// evidence -- the same principle submit.ts's assertRunIntact applies to
// candidate and curator submissions, since a lint round is written into the
// same manifest-tracked directory through the same writeOwned choke point.
function assertRunUsable(runId: string, root: string): RunStatus {
  const status = runStatus(runId, root);
  if (!status.manifest.ok) {
    throw new InputError(
      `run ${runId} failed manifest verification ` +
        `(tampered: ${status.manifest.tampered.length}, unknown: ${status.manifest.unknown.length}, missing: ${status.manifest.missing.length}); ` +
        'refusing to add further evidence',
    );
  }
  return status;
}

// `wos lint --run <id>`: runs the same rule engine as corpus-mode `wos
// lint`, but over a run's submitted candidates instead of the corpus, and
// writes the result into `lint/<n>.json` through writeOwned so the manifest
// -- and therefore delivery validate's verdict -- can only ever see rounds
// the kernel itself produced.
export function runLintForRun(options: {
  runId: string;
  bindingsPath: string;
  briefPath: string;
  // Test-only escape hatch, mirroring runLint's own -- exercises engine
  // mechanics against a private rule set instead of RUN_RULES.
  rules?: Rule[];
}): { envelope: Envelope; errorCount: number; warnCount: number; index: number } {
  const bindings = loadBindings(options.bindingsPath);
  const status = assertRunUsable(options.runId, bindings.root);
  const dir = status.dir;
  // Both refused before componentType is trusted from `--brief`, and before
  // `bindings.budgets`/`bindings.lint.severity` govern this round: neither
  // file is allowed to differ from the one `run start` pinned into
  // meta.json, or a fake brief/bindings pair could retarget which budget or
  // severity table gates a run's candidates while the real, pinned files
  // still read clean at `delivery validate` time (Phase D review finding 2
  // and finding 3).
  assertBriefMatchesRun(status.meta, options.briefPath);
  assertBindingsMatchesRun(status.meta, options.bindingsPath);
  // componentType comes from the brief, not from any per-candidate claim --
  // every candidate in a run drafts the same brief, so there is exactly one
  // componentType for the whole run, the same fact runStart itself already
  // trusted when it validated this brief before the run could begin.
  const brief = validateBrief(options.briefPath, bindings);
  const rules = options.rules ?? RUN_RULES;
  rejectUnknownRuleIds(bindings, rules);

  const glossary = compileGlossary(bindings);
  const targets = buildTargetsFromRunCandidates(dir, bindings.product, brief.componentType);
  const content = loadContentPack(bindings);
  const ctx: RuleContext = { bindings, glossary, targets, content };
  const findings = executeRules(ctx, rules);
  const { errorCount, warnCount } = countBySeverity(findings);

  const index = nextLintRound(dir);
  const envelope = makeEnvelope('lint', findings, {
    product: bindings.product,
    run: options.runId,
    round: index,
    strings: targets.length,
    rules: rules.length,
    errorCount,
    warnCount,
    glossaryHash: glossary.hash,
    // {relPath: sha256}, read from the manifest, of every candidates/*.json
    // file this round actually linted -- delivery validate's
    // lint/covers-current-candidates condition compares this against the
    // manifest's *current* set, so re-submitting candidates after a clean
    // round no longer ships copy that was never linted (Phase D review
    // finding 1).
    candidatesHash: manifestCandidateHashes(dir),
  });
  writeOwned(dir, `lint/${String(index).padStart(3, '0')}.json`, JSON.stringify(envelope, null, 2) + '\n');

  return { envelope, errorCount, warnCount, index };
}

// Lints exactly one ad hoc string -- no corpus read, no run directory, no
// disk write. This is the third lint entry point (corpus-mode `runLint`,
// run-mode `runLintForRun`, and this one), and exists because spec §6's MCP
// server needs a genuine kernel function to call for its `lint_text` tool
// rather than reimplementing rule-engine plumbing itself: "no workflow logic
// in the transport" (the plan's Task F5) means the linting itself has to
// live here, in the kernel, not in src/mcp/server.ts.
export function lintAdhocText(options: {
  bindingsPath: string;
  text: string;
  componentType?: string;
  locale?: string;
  // Test-only escape hatch, mirroring runLint's and runLintForRun's own.
  rules?: Rule[];
}): { envelope: Envelope; errorCount: number; warnCount: number } {
  const bindings = loadBindings(options.bindingsPath);
  const rules = options.rules ?? RUN_RULES;
  rejectUnknownRuleIds(bindings, rules);

  const locale = options.locale ?? bindings.locales[0]!;
  if (!bindings.locales.includes(locale)) {
    throw new InputError(`locale not configured in bindings: ${locale}`);
  }
  // Unlike wos context's --component-type, an unrecognised componentType
  // here is not rejected: length/over-budget and the style-en rules already
  // treat "no budget/group configured for this type" as "nothing to check"
  // rather than an error (see length.ts's own comment), so a caller probing
  // a not-yet-registered component type gets an honest "no rule fired" back
  // instead of a hard failure.
  const componentType = options.componentType ?? null;

  const glossary = compileGlossary(bindings);
  const content = loadContentPack(bindings);
  const target: LintTarget = {
    product: bindings.product,
    locale,
    // Not a real i18n source path -- filterByFile-style file matching (see
    // runLint above) never runs over this single-target mode, so nothing
    // downstream depends on this string resolving to an actual corpus file.
    file: 'mcp/lint-text',
    key: 'adhoc',
    text: options.text.normalize('NFC'),
    componentType,
  };
  const ctx: RuleContext = { bindings, glossary, targets: [target], content };
  const findings = executeRules(ctx, rules);
  const { errorCount, warnCount } = countBySeverity(findings);

  const envelope = makeEnvelope('lint_text', findings, {
    product: bindings.product,
    componentType,
    locale,
    errorCount,
    warnCount,
    glossaryHash: glossary.hash,
  });

  return { envelope, errorCount, warnCount };
}
