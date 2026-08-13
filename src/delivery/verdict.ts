// This is the module spec principle 1 exists for. Every condition below
// reads a file the kernel itself wrote (manifest.json, lint/*.json,
// budget.json, meta.json, curator.json -- all produced through writeOwned
// by earlier tasks) or resolves independently (brief evidence_refs, against
// the filesystem). No field an agent authored is trusted at face value: a
// contract's own `glossary_version` is never read here at all -- drift is
// judged against `meta.json`'s glossaryHash, which the kernel computed and
// wrote at `run start`, before any agent touched the run. A candidate's or
// curator finding's *content* is never interpreted, only counted or located.
//
// Every condition is evaluated independently and defensively (a read that
// throws becomes a failed condition, not a crashed command) so that a
// tampered or incomplete run still produces a full qualification record
// instead of an exit-2 crash -- the DoD requires `delivery validate` to
// *report* a rejection, not fall over. This is also why `manifest/intact`
// is just one condition among the others rather than a short-circuiting
// guard: a forged lint/000.json that claims zero findings must still fail
// the manifest condition even though, read on its own, its content looks
// clean. Trust comes from the hash, never from the content.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import type { Finding } from '../envelope.ts';
import { readJsonRecord } from './brief.ts';
import type { ManifestVerification, RunMeta } from './run.ts';
import { runStatus, writeOwned } from './run.ts';

export type VerdictName = 'QUALIFIED' | 'DRAFT_WITH_CONCERNS' | 'BLOCKED_BY_EVIDENCE';

export type VerdictCondition = {
  id: string;
  ok: boolean;
  // The file (or directory) the kernel read to decide this condition --
  // named explicitly so a reader of a qualification record never has to
  // guess where an `ok: false` came from.
  evidenceSource: string;
  detail: Record<string, unknown>;
};

export type QualificationRecord = {
  runId: string;
  verdict: VerdictName;
  conditions: VerdictCondition[];
};

const LINT_ROUND_FILE = /^(\d{3})\.json$/;
const MAX_REPAIR_ROUNDS = 3;

// Sorted lexicographically, which for zero-padded 3-digit names is also
// numeric order -- mirrors src/lint/run.ts's own round-counting convention.
function listLintRounds(dir: string): string[] {
  const lintDir = join(dir, 'lint');
  if (!existsSync(lintDir)) return [];
  return readdirSync(lintDir)
    .filter((name) => LINT_ROUND_FILE.test(name))
    .sort();
}

function checkManifestIntact(manifest: ManifestVerification): VerdictCondition {
  return {
    id: 'manifest/intact',
    ok: manifest.ok,
    evidenceSource: 'manifest.json',
    detail: { tampered: manifest.tampered, unknown: manifest.unknown, missing: manifest.missing },
  };
}

type LintReport = { findings: { severity: string }[] };

// Reads whatever bytes are on disk, forged or not -- the manifest condition
// above is what catches a forged report; this condition only answers "does
// the latest round, read at face value, claim zero errors".
function checkLintClean(dir: string): VerdictCondition {
  const rounds = listLintRounds(dir);
  if (rounds.length === 0) {
    return {
      id: 'lint/latest-round-clean',
      ok: false,
      evidenceSource: 'lint/',
      detail: { reason: 'no lint round has run yet' },
    };
  }
  const latest = rounds[rounds.length - 1]!;
  const evidenceSource = `lint/${latest}`;
  try {
    const report = JSON.parse(readFileSync(join(dir, 'lint', latest), 'utf8')) as LintReport;
    const errorCount = report.findings.filter((f) => f.severity === 'error').length;
    return { id: 'lint/latest-round-clean', ok: errorCount === 0, evidenceSource, detail: { errorCount } };
  } catch {
    return {
      id: 'lint/latest-round-clean',
      ok: false,
      evidenceSource,
      detail: { reason: 'could not read lint report' },
    };
  }
}

// The repair-round cap is counted from the directory listing, never from a
// field -- see src/lint/run.ts's nextLintRound for the write-side half of
// this same rule (spec §4.5's "kernel đếm").
function checkRepairRounds(dir: string): VerdictCondition {
  const rounds = listLintRounds(dir);
  return {
    id: 'lint/repair-rounds-within-cap',
    ok: rounds.length <= MAX_REPAIR_ROUNDS,
    evidenceSource: 'lint/',
    detail: { rounds: rounds.length, cap: MAX_REPAIR_ROUNDS },
  };
}

// Reads the contract's `locales` field directly off disk rather than through
// validateContract -- that function re-validates the brief it names,
// including evidence_refs, and would throw on exactly the run this
// condition still needs to evaluate (a brief whose evidence went stale after
// run start). Shape was already enforced once, at `run submit` time; this
// read only needs the one field.
function readContractLocales(contractPath: string): string[] {
  const raw = readJsonRecord(contractPath, 'contract');
  const locales = raw.locales;
  if (!Array.isArray(locales)) return [];
  return locales.filter((l): l is string => typeof l === 'string');
}

function checkCandidatesAllLocales(dir: string, contractPath: string): VerdictCondition {
  let locales: string[];
  try {
    locales = readContractLocales(contractPath);
  } catch {
    return {
      id: 'candidates/all-contract-locales-present',
      ok: false,
      evidenceSource: contractPath,
      detail: { reason: 'could not read contract' },
    };
  }
  const candidatesDir = join(dir, 'candidates');
  const present = existsSync(candidatesDir)
    ? new Set(
        readdirSync(candidatesDir)
          .filter((name) => name.endsWith('.json'))
          .map((name) => name.slice(0, -'.json'.length)),
      )
    : new Set<string>();
  const missing = locales.filter((locale) => !present.has(locale));
  return {
    id: 'candidates/all-contract-locales-present',
    ok: locales.length > 0 && missing.length === 0,
    evidenceSource: 'candidates/',
    detail: { contractLocales: locales, missing },
  };
}

type BudgetReportFile = { entries: { overBudget: boolean }[] };

function checkBudgetWithinLimit(dir: string): VerdictCondition {
  const path = join(dir, 'budget.json');
  if (!existsSync(path)) {
    return {
      id: 'budget/checked-and-within-limit',
      ok: false,
      evidenceSource: 'budget.json',
      detail: { reason: 'budget.json not found -- budget check has not run' },
    };
  }
  try {
    const budget = JSON.parse(readFileSync(path, 'utf8')) as BudgetReportFile;
    const overBudgetCount = budget.entries.filter((entry) => entry.overBudget).length;
    return {
      id: 'budget/checked-and-within-limit',
      ok: overBudgetCount === 0,
      evidenceSource: 'budget.json',
      detail: { overBudgetCount },
    };
  } catch {
    return {
      id: 'budget/checked-and-within-limit',
      ok: false,
      evidenceSource: 'budget.json',
      detail: { reason: 'could not read budget.json' },
    };
  }
}

// Compared against `meta.json`, not the contract's own `glossary_version` --
// see this file's header comment. `meta.glossaryHash` was written by the
// kernel at `run start`, before any agent-authored artefact existed for this
// run, so it needs no resolution against a self-declared field at all.
function checkGlossaryNoDrift(bindings: Bindings, meta: RunMeta): VerdictCondition {
  try {
    const glossary = compileGlossary(bindings);
    return {
      id: 'glossary/no-drift',
      ok: glossary.hash === meta.glossaryHash,
      evidenceSource: 'meta.json',
      detail: { current: glossary.hash, pinnedAtRunStart: meta.glossaryHash },
    };
  } catch {
    return {
      id: 'glossary/no-drift',
      ok: false,
      evidenceSource: 'meta.json',
      detail: { reason: 'could not recompile glossary' },
    };
  }
}

type CuratorFile = { status: string }[];

// Absence of curator.json is read as zero findings, not as a missing
// review: the condition is literally "0 unresolved curator finding" (spec
// §4.5), and there is nothing to count when the curator has not submitted
// yet. The kernel only ever counts `status`, never the prose fields --
// spec §4.5's "curator nộp, kernel chỉ đếm status".
function checkCuratorResolved(dir: string): VerdictCondition {
  const path = join(dir, 'curator.json');
  if (!existsSync(path)) {
    return {
      id: 'curator/all-resolved',
      ok: true,
      evidenceSource: 'curator.json',
      detail: { open: 0, note: 'no curator findings submitted' },
    };
  }
  try {
    const findings = JSON.parse(readFileSync(path, 'utf8')) as CuratorFile;
    const open = findings.filter((finding) => finding.status === 'open').length;
    return { id: 'curator/all-resolved', ok: open === 0, evidenceSource: 'curator.json', detail: { open } };
  } catch {
    return {
      id: 'curator/all-resolved',
      ok: false,
      evidenceSource: 'curator.json',
      detail: { reason: 'could not read curator.json' },
    };
  }
}

function evidenceRefResolves(bindings: Bindings, ref: string): boolean {
  if (existsSync(join(bindings.root, ref))) return true;
  return bindings.evidenceRefPatterns.some((source) => new RegExp(source).test(ref));
}

// Re-resolves every evidence_ref against the live filesystem, independent
// of whatever validateBrief decided at `run start` -- a file that existed
// then and was deleted since is exactly what this condition exists to
// catch (Required test 6). Reads the brief's raw `evidence_refs` field
// directly rather than going through validateBrief, which would throw on
// the very condition this function is trying to report gracefully.
function checkEvidenceResolves(bindings: Bindings, briefPath: string): VerdictCondition {
  let refs: string[];
  try {
    const raw = readJsonRecord(briefPath, 'brief');
    refs = Array.isArray(raw.evidence_refs)
      ? raw.evidence_refs.filter((ref): ref is string => typeof ref === 'string')
      : [];
  } catch {
    return {
      id: 'brief/evidence-resolves',
      ok: false,
      evidenceSource: briefPath,
      detail: { reason: 'could not read brief' },
    };
  }
  const unresolved = refs.filter((ref) => !evidenceRefResolves(bindings, ref));
  return {
    id: 'brief/evidence-resolves',
    ok: refs.length > 0 && unresolved.length === 0,
    evidenceSource: briefPath,
    detail: { unresolved },
  };
}

// `contract/glossary-drift` is the spec-established finding name (§4.4) for
// this one condition; every other condition's finding rule is simply its
// condition id, since no other name was already promised anywhere.
function findingRuleFor(conditionId: string): string {
  return conditionId === 'glossary/no-drift' ? 'contract/glossary-drift' : conditionId;
}

// `wos delivery validate`: the only command allowed to emit QUALIFIED /
// DRAFT_WITH_CONCERNS / BLOCKED_BY_EVIDENCE, and it does so purely by
// reading the table above -- nothing here is a claim an agent made about
// itself (spec §2 principle 1).
export function validateDelivery(options: {
  runId: string;
  bindingsPath: string;
  briefPath: string;
  contractPath: string;
}): { record: QualificationRecord; findings: Finding[] } {
  const bindings = loadBindings(options.bindingsPath);
  const status = runStatus(options.runId, bindings.root);
  const { dir, meta, manifest } = status;

  const conditions: VerdictCondition[] = [
    checkManifestIntact(manifest),
    checkLintClean(dir),
    checkRepairRounds(dir),
    checkCandidatesAllLocales(dir, options.contractPath),
    checkBudgetWithinLimit(dir),
    checkGlossaryNoDrift(bindings, meta),
    checkCuratorResolved(dir),
    checkEvidenceResolves(bindings, options.briefPath),
  ];

  const evidenceCondition = conditions.find((c) => c.id === 'brief/evidence-resolves')!;
  const otherConditions = conditions.filter((c) => c !== evidenceCondition);
  // Evidence takes priority over every other reject reason: a run that is
  // both tampered and missing its evidence is reported as blocked, not
  // merely "with concerns" -- generation must not proceed on either
  // account, but BLOCKED_BY_EVIDENCE is the more actionable of the two.
  const verdict: VerdictName = !evidenceCondition.ok
    ? 'BLOCKED_BY_EVIDENCE'
    : otherConditions.every((c) => c.ok)
      ? 'QUALIFIED'
      : 'DRAFT_WITH_CONCERNS';

  const record: QualificationRecord = { runId: options.runId, verdict, conditions };

  // An OUTPUT, not an input (see the Phase D plan's design decisions): no
  // command ever reads this file back to decide anything. It is written
  // through writeOwned like every other kernel-produced artefact, even into
  // a run whose manifest already fails -- doing so cannot launder the prior
  // corruption, since verifyManifest still reports every previously-known
  // bad path on the next call regardless of what gets added afterward.
  writeOwned(dir, 'qualification-record.json', JSON.stringify(record, null, 2) + '\n');

  const findings: Finding[] = conditions
    .filter((c) => !c.ok)
    .map((c) => ({
      rule: findingRuleFor(c.id),
      severity: 'error',
      message: `delivery condition failed: ${c.id} (${c.evidenceSource})`,
      data: c.detail,
    }));

  return { record, findings };
}
