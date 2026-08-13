// Candidates and curator findings are the only two artefact types an agent
// authors and hands to the kernel during a run -- everything else under
// `.wos/run/<id>/` is kernel-produced (meta.json, manifest.json, and, from
// later tasks, lint/*.json and budget.json). The agent never writes into
// the run directory itself: it hands the kernel a JSON file on disk
// somewhere outside `.wos/run/`, and this module reads it, validates its
// shape, and re-serialises it through `writeOwned` so the manifest --
// and therefore the verdict -- only ever describes bytes the kernel itself
// chose to write. That is the mechanism spec §4.5 depends on, not a
// convention an agent could route around by writing the file directly.
//
// A run whose manifest already fails to verify refuses every submission
// outright (see assertRunIntact below): once a run is tampered, accepting
// more input into it would just launder the tamper into new, legitimate-
// looking artefacts.
import { readFileSync } from 'node:fs';
import { InputError } from '../errors.ts';
import { loadBindings } from '../config/bindings.ts';
import { parseJsonc } from '../config/jsonc.ts';
import { isPlainObject } from './brief.ts';
import { validateContract } from './contract.ts';
import type { RunStatus } from './run.ts';
import { assertBriefMatchesRun, pinContractHash, runStatus, writeOwned } from './run.ts';

export type Candidate = { id: string; locale: string; text: string };

export type CuratorStatus = 'open' | 'resolved';

export type CuratorFinding = {
  candidateId: string;
  severity: string;
  evidence: string;
  suggestion: string;
  status: CuratorStatus;
};

// Spec §5.2: copy-writer submits at most 3 candidates per locale.
const MAX_CANDIDATES_PER_LOCALE = 3;

const CURATOR_STATUSES = new Set<string>(['open', 'resolved']);

function readJsonArray(path: string, kind: string): unknown[] {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new InputError(`cannot read ${kind} file: ${path}`);
  }
  const parsed = parseJsonc<unknown>(raw, path);
  if (!Array.isArray(parsed)) {
    throw new InputError(`${path}: ${kind} must be a JSON array`);
  }
  return parsed;
}

// A tampered run buys an agent nothing: refusing the submission here, before
// any writeOwned call, means a forged run can never grow new, apparently
// legitimate evidence on top of the tamper it already carries.
function assertRunIntact(runId: string, root: string): RunStatus {
  const status = runStatus(runId, root);
  const { manifest } = status;
  if (!manifest.ok) {
    throw new InputError(
      `run ${runId} failed manifest verification ` +
        `(tampered: ${manifest.tampered.length}, unknown: ${manifest.unknown.length}, missing: ${manifest.missing.length}); ` +
        'refusing further submissions',
    );
  }
  return status;
}

function requireString(record: Record<string, unknown>, field: string, path: string, index: number): string {
  const value = record[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new InputError(`${path}: entry [${index}].${field} must be a non-empty string`);
  }
  return value;
}

// Candidate ids are content-derived from the submission itself -- locale
// plus the candidate's 1-based position within that locale's group -- not
// generated (no Date.now(), no Math.random(), no counter kept anywhere the
// kernel would have to persist separately from the file it just wrote).
// Curator findings reference these ids, so re-submitting the same payload
// must produce the same ids every time.
function parseCandidateEntries(path: string, contractLocales: ReadonlySet<string>): Candidate[] {
  const raw = readJsonArray(path, 'candidates');
  const seenPerLocale = new Map<string, number>();
  return raw.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new InputError(`${path}: entry [${index}] must be an object`);
    }
    const locale = requireString(entry, 'locale', path, index);
    const text = requireString(entry, 'text', path, index);
    if (!contractLocales.has(locale)) {
      throw new InputError(`${path}: entry [${index}] names a locale not in the contract: ${locale}`);
    }
    const position = (seenPerLocale.get(locale) ?? 0) + 1;
    seenPerLocale.set(locale, position);
    if (position > MAX_CANDIDATES_PER_LOCALE) {
      throw new InputError(`${path}: more than ${MAX_CANDIDATES_PER_LOCALE} candidates for locale: ${locale}`);
    }
    return { id: `${locale}-${position}`, locale, text };
  });
}

function groupByLocale(candidates: Candidate[]): Map<string, Candidate[]> {
  const grouped = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const group = grouped.get(candidate.locale);
    if (group === undefined) {
      grouped.set(candidate.locale, [candidate]);
    } else {
      group.push(candidate);
    }
  }
  return grouped;
}

// One file per locale under `candidates/` (spec §4.5's tree), so a later
// task (`wos lint --run`, `wos delivery validate`) can answer "does every
// contract locale have a candidate" by listing this directory instead of
// parsing a combined file and re-deriving locale membership.
export function submitCandidates(options: {
  runId: string;
  bindingsPath: string;
  briefPath: string;
  contractPath: string;
  candidatesPath: string;
}): { written: Candidate[] } {
  const bindings = loadBindings(options.bindingsPath);
  const status = assertRunIntact(options.runId, bindings.root);
  // Refused before the contract's brief_id check trusts whatever `--brief`
  // is passed here: that check only proves the contract names the brief's
  // own declared `id`, not that this is the exact brief `run start` pinned
  // (Phase D review finding 2).
  assertBriefMatchesRun(status.meta, options.briefPath);
  const { contract } = validateContract({
    contractPath: options.contractPath,
    briefPath: options.briefPath,
    bindings,
  });
  const contractLocales = new Set(contract.locales);
  const candidates = parseCandidateEntries(options.candidatesPath, contractLocales);
  // Pinned only once parsing has actually succeeded: a submission rejected
  // for a bad locale or too many candidates must not leave meta.json pinned
  // to a contract that never produced any accepted evidence.
  let contractBytes: string;
  try {
    contractBytes = readFileSync(options.contractPath, 'utf8');
  } catch {
    throw new InputError(`cannot read contract file: ${options.contractPath}`);
  }
  pinContractHash(status.dir, status.meta, contractBytes);
  for (const [locale, entries] of groupByLocale(candidates)) {
    writeOwned(status.dir, `candidates/${locale}.json`, JSON.stringify(entries, null, 2) + '\n');
  }
  return { written: candidates };
}

// The kernel only ever counts `status` -- it never reads `evidence` or
// `suggestion` as anything but opaque prose for a human, per spec §4.5's
// "0 unresolved curator finding" row: curator submits, kernel counts.
function parseCuratorEntries(path: string): CuratorFinding[] {
  const raw = readJsonArray(path, 'curator findings');
  return raw.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new InputError(`${path}: entry [${index}] must be an object`);
    }
    const candidateId = requireString(entry, 'candidateId', path, index);
    const severity = requireString(entry, 'severity', path, index);
    const evidence = requireString(entry, 'evidence', path, index);
    const suggestion = requireString(entry, 'suggestion', path, index);
    const status = entry.status;
    if (typeof status !== 'string' || !CURATOR_STATUSES.has(status)) {
      throw new InputError(`${path}: entry [${index}].status must be one of open, resolved`);
    }
    return { candidateId, severity, evidence, suggestion, status: status as CuratorStatus };
  });
}

export function submitCurator(options: {
  runId: string;
  bindingsPath: string;
  curatorPath: string;
}): { written: CuratorFinding[] } {
  const bindings = loadBindings(options.bindingsPath);
  const status = assertRunIntact(options.runId, bindings.root);
  const findings = parseCuratorEntries(options.curatorPath);
  writeOwned(status.dir, 'curator.json', JSON.stringify(findings, null, 2) + '\n');
  return { written: findings };
}
