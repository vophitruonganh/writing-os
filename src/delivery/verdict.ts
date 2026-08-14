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
// A file the kernel wrote is only trustworthy evidence of *what it examined*
// if it says so and that claim is checked: `lint/<n>.json` and `budget.json`
// each carry a `candidatesHash` map (relPath -> sha256, read off the
// manifest at the moment they ran) and the corresponding
// `.../covers-current-candidates` condition below fails if candidates were
// resubmitted since -- otherwise a clean lint round from before a
// resubmission would still read as clean evidence for whatever is on disk
// now. The same principle applies to the two files an agent hands the
// kernel by naming a path on the command line rather than through
// `writeOwned`: `--brief` and `--contract` are re-hashed here and compared
// against `meta.json`'s pins (`briefHash` always, `contractHash` from the
// first `run submit --candidates` on) rather than trusted just because the
// file happens to parse -- otherwise swapping either file at validate time
// would validate a run against evidence it was never actually run against.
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
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { loadBindings } from '../config/bindings.ts';
import { compileGlossary } from '../glossary/compile.ts';
import type { Finding } from '../envelope.ts';
import { readJsonRecord } from './brief.ts';
import type { ManifestVerification, RunMeta } from './run.ts';
import { manifestCandidateHashes, runStatus, siblingRunIds, writeOwned } from './run.ts';
import { appendReceipt } from './ledger.ts';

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
  // Sibling run directories that share this run's briefId, not counting this
  // run itself -- information for a human reviewer, never a gate. Task E1:
  // a brief worked on honestly several times over its life is not the thing
  // the repair-round cap exists to stop (see this file's checkRepairRounds).
  priorSessions: number;
  conditions: VerdictCondition[];
};

const LINT_ROUND_FILE = /^(\d{3})\.json$/;
const MAX_REPAIR_ROUNDS = 3;

function sha256Hex(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

// True only if both maps name the exact same paths with the exact same
// hashes -- a candidate resubmitted with identical bytes still changes
// nothing (same hash, same key), but a resubmission, a dropped locale, or an
// added one all show up as a mismatch here.
function sameHashMap(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key, index) => key === bKeys[index] && a[key] === b[key]);
}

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

type LintReport = { findings: { severity: string }[]; meta?: { candidatesHash?: Record<string, string> } };

// Reads whatever bytes are on disk, forged or not -- the manifest condition
// above is what catches a forged report; this condition only answers "does
// the latest round, read at face value, claim zero errors". Whether that
// round actually covers the candidates on disk *right now* is a separate
// question, answered by lint/covers-current-candidates below.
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

// Binds the latest lint round to the candidate bytes it actually examined:
// `lint/<n>.json`'s own `candidatesHash` (recorded off the manifest at lint
// time, per src/lint/run.ts) must exactly equal the manifest's *current*
// candidate hashes. Without this, re-submitting candidates after a clean
// lint round leaves lint/latest-round-clean reading a report that was never
// about the copy now sitting in candidates/ (Phase D review finding 1).
function checkLintCoversCurrentCandidates(dir: string): VerdictCondition {
  const rounds = listLintRounds(dir);
  if (rounds.length === 0) {
    return {
      id: 'lint/covers-current-candidates',
      ok: false,
      evidenceSource: 'lint/',
      detail: { reason: 'no lint round has run yet' },
    };
  }
  const latest = rounds[rounds.length - 1]!;
  const evidenceSource = `lint/${latest}`;
  try {
    const report = JSON.parse(readFileSync(join(dir, 'lint', latest), 'utf8')) as LintReport;
    const recorded = report.meta?.candidatesHash ?? {};
    const current = manifestCandidateHashes(dir);
    return {
      id: 'lint/covers-current-candidates',
      ok: sameHashMap(recorded, current),
      evidenceSource,
      detail: { recorded, current },
    };
  } catch {
    return {
      id: 'lint/covers-current-candidates',
      ok: false,
      evidenceSource,
      detail: { reason: 'could not read lint report' },
    };
  }
}

// Task E1: counts `lint/` in this run directory only, not across every
// sibling run sharing the brief. The Phase D fix (review finding 8) summed
// across siblings specifically so restarting via `run start` could not reset
// the counter for free -- but that made the cap cumulative across a brief's
// entire lifetime instead of bounding one delivery session, and a brief
// worked on honestly four separate times, one clean round each, could never
// qualify again on the fourth. A cap exists to stop a machine looping
// forever *inside one delivery*; restarting produces a fresh, honest run, it
// does not forge anything (see the visibility this loses, on purpose,
// tracked separately by countPriorSessions below, which is informational
// and never gates). Counting directory contents, never a field, is
// unchanged from before -- see src/lint/run.ts's nextLintRound for the
// write-side half of this same rule (spec §4.5's "kernel đếm").
function checkRepairRounds(dir: string): VerdictCondition {
  const rounds = listLintRounds(dir).length;
  return {
    id: 'lint/repair-rounds-within-cap',
    ok: rounds <= MAX_REPAIR_ROUNDS,
    evidenceSource: 'lint/ (this run only)',
    detail: { rounds, cap: MAX_REPAIR_ROUNDS },
  };
}

// Every other run directory sharing this run's briefId, not counting this
// run itself. Surfaced on the qualification record as information for a
// human reviewer -- a brief reaching its fourth honest session is worth
// knowing about, even though Task E1 removes it as a reason to reject the
// fourth session outright.
function countPriorSessions(root: string, runId: string): number {
  return siblingRunIds(root, runId).filter((id) => id !== runId).length;
}

// The required locale set comes from `meta.json`'s `locales` -- written by
// `runStart` from the validated brief, before any agent artefact existed for
// this run -- never from the `--contract` file a caller passes on the
// command line. A contract's own `locales` previously decided this
// condition, so a narrower contract at validate time could qualify a
// two-locale brief on candidates for one locale (Phase D review finding 2);
// contract.ts separately refuses to validate a contract whose locales don't
// cover the brief's, but this condition no longer depends on that holding.
function checkCandidatesAllLocales(dir: string, meta: RunMeta): VerdictCondition {
  const locales = meta.locales;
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
    evidenceSource: 'meta.json + candidates/',
    detail: { requiredLocales: locales, missing },
  };
}

type BudgetReportFile = { entries: { overBudget: boolean }[]; candidatesHash?: Record<string, string> };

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

// Same principle as lint/covers-current-candidates, applied to budget.json:
// a candidate resubmitted after a within-budget check must not still read
// as "checked and within limit" for bytes budget.json never measured.
function checkBudgetCoversCurrentCandidates(dir: string): VerdictCondition {
  const path = join(dir, 'budget.json');
  if (!existsSync(path)) {
    return {
      id: 'budget/covers-current-candidates',
      ok: false,
      evidenceSource: 'budget.json',
      detail: { reason: 'budget.json not found -- budget check has not run' },
    };
  }
  try {
    const budget = JSON.parse(readFileSync(path, 'utf8')) as BudgetReportFile;
    const recorded = budget.candidatesHash ?? {};
    const current = manifestCandidateHashes(dir);
    return {
      id: 'budget/covers-current-candidates',
      ok: sameHashMap(recorded, current),
      evidenceSource: 'budget.json',
      detail: { recorded, current },
    };
  } catch {
    return {
      id: 'budget/covers-current-candidates',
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

// The contract is pinned into `meta.json` the first time a run sees one (the
// first `run submit --candidates`, via src/delivery/run.ts's
// pinContractHash) -- this recomputes the sha256 of the `--contract` file
// passed here and compares it against that pin, rather than trusting
// whatever file happens to be named on the command line at validate time
// (Phase D review finding 4). A run with no candidates submitted yet has no
// pin to compare against, which fails this condition -- correctly, since
// such a run cannot be QUALIFIED on any other condition either.
function checkContractMatchesRun(meta: RunMeta, contractPath: string): VerdictCondition {
  if (meta.contractHash === null) {
    return {
      id: 'contract/matches-run',
      ok: false,
      evidenceSource: 'meta.json',
      detail: { reason: 'no contract pinned yet -- no candidates submitted' },
    };
  }
  try {
    const bytes = readFileSync(contractPath, 'utf8');
    const hash = `sha256:${sha256Hex(bytes)}`;
    return {
      id: 'contract/matches-run',
      ok: hash === meta.contractHash,
      evidenceSource: 'meta.json',
      detail: { current: hash, pinnedAtFirstSubmit: meta.contractHash },
    };
  } catch {
    return {
      id: 'contract/matches-run',
      ok: false,
      evidenceSource: contractPath,
      detail: { reason: 'could not read contract file' },
    };
  }
}

type CuratorFile = { status: string }[];

// Absence of curator.json is read as zero *open* findings, not as a missing
// review: this condition is literally "0 unresolved curator finding" (spec
// §4.5), and there is nothing to count when the curator has not submitted
// yet. Whether a review happened *at all* is curator/reviewed's question,
// not this one's -- keeping them separate means a run with no curator
// submission fails on the honestly-named condition instead of this one
// silently passing on an absence it was never meant to certify (Phase D
// review finding 7). The kernel only ever counts `status`, never the prose
// fields -- spec §4.5's "curator nộp, kernel chỉ đếm status".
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

// A run where the curator agent never ran at all must not be
// indistinguishable from one that reviewed and found nothing -- QUALIFIED
// requires a curator submission to exist, even though an empty one (`[]`)
// is a legitimate, resolved review.
function checkCuratorReviewed(dir: string): VerdictCondition {
  const path = join(dir, 'curator.json');
  const ok = existsSync(path);
  return {
    id: 'curator/reviewed',
    ok,
    evidenceSource: 'curator.json',
    detail: ok ? {} : { reason: 'no curator findings submitted' },
  };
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

// `meta.briefHash` was pinned at `run start`, before any evidence resolution
// happened -- this recomputes the sha256 of the `--brief` file passed here
// and compares it against that pin. Without this, swapping the `--brief`
// file at validate time re-points brief/evidence-resolves at a different
// document's evidence_refs entirely: a run legitimately blocked because its
// real evidence went stale could be handed a different brief whose
// evidence_refs happen to resolve, and pass (Phase D review finding 3) --
// exactly the "ghim mà không đối chiếu thì không phải ghim" failure spec
// §4.4 names as v1's bug, reintroduced at the one field v1's fix forgot to
// re-check.
function checkBriefMatchesRun(meta: RunMeta, briefPath: string): VerdictCondition {
  try {
    const bytes = readFileSync(briefPath, 'utf8');
    const hash = `sha256:${sha256Hex(bytes)}`;
    return {
      id: 'brief/matches-run',
      ok: hash === meta.briefHash,
      evidenceSource: 'meta.json',
      detail: { current: hash, pinnedAtRunStart: meta.briefHash },
    };
  } catch {
    return {
      id: 'brief/matches-run',
      ok: false,
      evidenceSource: briefPath,
      detail: { reason: 'could not read brief file' },
    };
  }
}

// `meta.bindingsHash` was pinned at `run start`, before any agent-authored
// artefact existed for this run -- mirrors checkContractMatchesRun and
// checkBriefMatchesRun, but for the one file `runLintForRun` and
// `checkBudget` both read `bindings.budgets`/`bindings.lint.severity` from.
// Without this, editing bindings.jsonc after `run start` (loosening a
// budget, turning a rule off) silently changes what counts as evidence for
// a run already in progress, and nothing else here would notice: the
// glossary hash only covers the layer files glossary.layers names, not the
// bindings file itself (Phase D review finding 3).
function checkBindingsNoDrift(meta: RunMeta, bindingsPath: string): VerdictCondition {
  try {
    const bytes = readFileSync(bindingsPath, 'utf8');
    const hash = `sha256:${sha256Hex(bytes)}`;
    return {
      id: 'bindings/no-drift',
      ok: hash === meta.bindingsHash,
      evidenceSource: 'meta.json',
      detail: { current: hash, pinnedAtRunStart: meta.bindingsHash },
    };
  } catch {
    return {
      id: 'bindings/no-drift',
      ok: false,
      evidenceSource: bindingsPath,
      detail: { reason: 'could not read bindings file' },
    };
  }
}

// `contract/glossary-drift` is the spec-established finding name (§4.4) for
// `glossary/no-drift`; every other condition's finding rule is simply its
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
    checkBriefMatchesRun(meta, options.briefPath),
    checkContractMatchesRun(meta, options.contractPath),
    checkLintClean(dir),
    checkLintCoversCurrentCandidates(dir),
    checkRepairRounds(dir),
    checkCandidatesAllLocales(dir, meta),
    checkBudgetWithinLimit(dir),
    checkBudgetCoversCurrentCandidates(dir),
    checkGlossaryNoDrift(bindings, meta),
    checkBindingsNoDrift(meta, options.bindingsPath),
    checkCuratorResolved(dir),
    checkCuratorReviewed(dir),
    checkEvidenceResolves(bindings, options.briefPath),
  ];

  const briefMatchesCondition = conditions.find((c) => c.id === 'brief/matches-run')!;
  const evidenceCondition = conditions.find((c) => c.id === 'brief/evidence-resolves')!;
  const otherConditions = conditions.filter((c) => c !== evidenceCondition && c !== briefMatchesCondition);
  // Evidence takes priority over every other reject reason: a run that is
  // both tampered and missing its evidence is reported as blocked, not
  // merely "with concerns" -- generation must not proceed on either
  // account, but BLOCKED_BY_EVIDENCE is the more actionable of the two. A
  // brief that does not match the one pinned at run start is folded into
  // the same priority bucket: evidence resolved against a foreign brief is
  // not evidence for this run at all, so it must not read as a pass any
  // more than genuinely unresolved evidence would.
  const verdict: VerdictName =
    !briefMatchesCondition.ok || !evidenceCondition.ok
      ? 'BLOCKED_BY_EVIDENCE'
      : otherConditions.every((c) => c.ok)
        ? 'QUALIFIED'
        : 'DRAFT_WITH_CONCERNS';

  const priorSessions = countPriorSessions(bindings.root, options.runId);
  const record: QualificationRecord = { runId: options.runId, verdict, priorSessions, conditions };

  // An OUTPUT, not an input (see the Phase D plan's design decisions): no
  // command ever reads this file back to decide anything. It is written
  // through writeOwned like every other kernel-produced artefact, even into
  // a run whose manifest already fails, since doing so cannot launder the
  // prior corruption -- verifyManifest still reports every previously-known
  // bad path on the next call regardless of what gets added afterward.
  writeOwned(dir, 'qualification-record.json', JSON.stringify(record, null, 2) + '\n');

  // Task F1: one receipt per terminal verdict, rejections included -- see
  // src/delivery/ledger.ts's header comment for why a ledger of only
  // successes teaches nothing. Written after the qualification record
  // above, from the same `conditions`/`verdict`/`priorSessions` values, so
  // the two can never disagree about what this validate call decided.
  appendReceipt(bindings, {
    briefId: meta.briefId,
    runId: options.runId,
    verdict,
    glossaryHash: meta.glossaryHash,
    locales: meta.locales,
    failedConditions: conditions.filter((c) => !c.ok).map((c) => c.id),
    priorSessions,
  });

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
