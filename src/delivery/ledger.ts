// Spec §7.1's decision ledger: `wos delivery validate` (src/delivery/verdict.ts) is the only
// writer, appending one receipt per terminal verdict -- QUALIFIED and every rejection alike,
// since a ledger that only remembers success cannot answer Phase F2's "why was this rejected"
// any better than an agent's own unverifiable memory of what it did. That is the same failure
// class the run directory (src/delivery/run.ts) exists to prevent, one layer up: a record
// `/copy-why` and `/copy-audit` can trust completely, or must say plainly it cannot answer from.
//
// Append-only, no timestamp: `appendReceipt` only ever grows the file, and order in it *is* the
// ordering -- CLAUDE.md's "no Date.now()" invariant needs no wall-clock field here any more than
// it does for a run id. The ledger lives in `writing/`, not `.wos/run/<id>/`, so it is out of
// `writeOwned`'s reach by construction (that function's contract is specifically the run
// directory, per its own header comment) -- this module is the ledger's equivalent choke point.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { InputError } from '../errors.ts';
import type { Bindings } from '../config/bindings.ts';
import type { VerdictName } from './verdict.ts';

export type LedgerReceipt = {
  briefId: string;
  runId: string;
  verdict: VerdictName;
  glossaryHash: string;
  locales: string[];
  // Condition ids only (never a condition's `detail`) -- the ledger records
  // *that* a delivery was rejected and on which named conditions, not a
  // second copy of the qualification record's evidence. The full record
  // stays in the run directory; this is a receipt, not a mirror of it.
  failedConditions: string[];
  priorSessions: number;
};

// `bindings.ledger === null` means "no ledger configured" -- nothing to do,
// not an error, mirroring how `content.pack`/`soul`/`toneMatrix` already
// treat absence (src/config/bindings.ts).
//
// `bindings.ledger` is config-loader-validated only as "a non-empty string"
// (asOptionalPath, src/config/bindings.ts) -- nothing stops it from pointing
// at `.wos/run/<id>/manifest.json` or escaping the product root entirely
// (`../../etc/passwd`). Either would corrupt kernel-owned run artefacts
// exactly the way `writeOwned`'s containment check exists to prevent one
// layer up, so this function is that same check for the ledger's own choke
// point.
export function appendReceipt(bindings: Bindings, receipt: LedgerReceipt): void {
  if (bindings.ledger === null) return;
  const root = resolve(bindings.root);
  const path = resolve(bindings.root, bindings.ledger);
  if (path !== root && !path.startsWith(root + sep)) {
    throw new InputError(`ledger must resolve inside the product root: ${bindings.ledger}`);
  }
  if (path.split(sep).includes('.wos')) {
    throw new InputError(`ledger must not point inside the kernel-owned .wos/ directory: ${bindings.ledger}`);
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, JSON.stringify(receipt) + '\n');
  } catch (error) {
    // Named here so a ledger write failure can never masquerade as a verdict
    // failure at the call site (src/delivery/verdict.ts) -- without this, an
    // fs error surfaces as a bare "EEXIST: ..." with no mention of `ledger`,
    // and the CLI reports ERROR/exit 2 for an otherwise-qualified delivery
    // with no way to tell which binding caused it.
    const message = error instanceof Error ? error.message : String(error);
    throw new InputError(`cannot append to ledger ${bindings.ledger}: ${message}`);
  }
}

const VERDICT_NAMES = new Set<VerdictName>(['QUALIFIED', 'DRAFT_WITH_CONCERNS', 'BLOCKED_BY_EVIDENCE']);

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

// `JSON.parse` succeeding proves the line is *some* valid JSON value, not
// that it is a receipt -- `42`, `"just a string"`, and `null` all parse
// cleanly and would otherwise flow out typed as LedgerReceipt with nothing
// downstream able to tell. A consumer filtering by `briefId` on a corrupt
// entry like that would report "no matching entry" on a file that is in
// fact malformed, collapsing exactly the distinction Task F1 built this
// reader to keep (not-configured / no-match / corrupt-at-line-N).
function isLedgerReceipt(value: unknown): value is LedgerReceipt {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.briefId === 'string' &&
    typeof r.runId === 'string' &&
    typeof r.verdict === 'string' &&
    VERDICT_NAMES.has(r.verdict as VerdictName) &&
    typeof r.glossaryHash === 'string' &&
    isStringArray(r.locales) &&
    isStringArray(r.failedConditions) &&
    typeof r.priorSessions === 'number'
  );
}

// Tolerates exactly the shape appendReceipt itself produces (one JSON object
// per line, trailing newline) by dropping the final empty split segment. Any
// other line that fails to parse, or parses but is not shaped like a
// receipt, is a corrupted ledger, not a row to skip past silently: a
// decision receipt a reader cannot trust completely is worse than one that
// says plainly it has no answer (Task F1 plan notes).
export function readLedger(path: string): LedgerReceipt[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf8');
  const lines = raw.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line, index) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new InputError(`${path}: malformed ledger entry at line ${index + 1}`);
    }
    if (!isLedgerReceipt(parsed)) {
      throw new InputError(`${path}: malformed ledger entry at line ${index + 1}`);
    }
    return parsed;
  });
}
