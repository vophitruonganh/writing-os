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
import { dirname, join } from 'node:path';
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
export function appendReceipt(bindings: Bindings, receipt: LedgerReceipt): void {
  if (bindings.ledger === null) return;
  const path = join(bindings.root, bindings.ledger);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(receipt) + '\n');
}

// Tolerates exactly the shape appendReceipt itself produces (one JSON object
// per line, trailing newline) by dropping the final empty split segment. Any
// other line that fails to parse is a corrupted ledger, not a row to skip
// past silently: a decision receipt a reader cannot trust completely is
// worse than one that says plainly it has no answer (Task F1 plan notes).
export function readLedger(path: string): LedgerReceipt[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf8');
  const lines = raw.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line, index) => {
    try {
      return JSON.parse(line) as LedgerReceipt;
    } catch {
      throw new InputError(`${path}: malformed ledger entry at line ${index + 1}`);
    }
  });
}
