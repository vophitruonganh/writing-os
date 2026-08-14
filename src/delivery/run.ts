// The run directory is the mechanism that makes spec principle 1 real: every
// artefact a verdict depends on must be something the kernel itself wrote,
// hashed, and can re-verify at validate time. `writeOwned` is the single
// choke point -- every later task (candidate/curator submission, `lint
// --run`, `budget check`) goes through it, so the manifest can never drift
// from what is actually on disk except by an agent bypassing the kernel
// entirely. `verifyManifest` catches that bypass two ways: `tampered` (a
// path the manifest already knows now hashes to something else) and
// `unknown` (a path exists that no writeOwned call produced -- forging a
// verdict input needs no editing at all if a brand new file is enough).
//
// This is tamper-evidence, not tamper-proofing, and the spec says so
// (§4.5): manifest.json cannot list its own hash without describing itself,
// so its integrity is pinned by a sidecar file living outside the run
// directory (manifestSidecarPath) instead. That closes the specific forgery
// Phase E-F review finding 1 reproduced -- rewriting a file and recomputing
// its row in manifest.json, which left manifest.json internally consistent
// with itself and so invisible to a check that never looked outside it --
// but it does not reach a forgery that also rewrites the sidecar to match,
// since both still live in the same working tree an agent controls before
// anything is committed. The layer that makes *that* forgery worthless is
// outside the kernel -- CI re-running `wos lint` and `wos delivery
// validate` independently on the MR, per spec §3 and §4.5.
//
// Run ids are content-derived (sha256 of the brief's raw bytes, truncated),
// not timestamps: CLAUDE.md's "no Date.now()" invariant exists for exactly
// this, and nothing about a run needs wall-clock ordering -- two runs of the
// same brief only need distinct, reproducible names.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, sep } from 'node:path';
import { InputError } from '../errors.ts';
import { loadBindings } from '../config/bindings.ts';
import { validateBrief } from './brief.ts';
import { compileGlossary } from '../glossary/compile.ts';

export type RunManifest = { version: 1; files: { path: string; sha256: string }[] };

export type RunMeta = {
  runId: string;
  briefId: string;
  briefHash: string;
  contractHash: string | null;
  glossaryHash: string;
  bindingsHash: string;
  locales: string[];
};

export type ManifestVerification = {
  ok: boolean;
  tampered: string[];
  unknown: string[];
  missing: string[];
};

export type RunStatus = {
  runId: string;
  dir: string;
  meta: RunMeta;
  manifest: ManifestVerification;
};

const RUN_ROOT_SEGMENTS = ['.wos', 'run'];
const MANIFEST_FILE = 'manifest.json';
const META_FILE = 'meta.json';

function sha256Hex(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

// The only shape `allocateRunId` ever produces: 12 hex characters, optionally
// followed by a `-<n>` collision suffix. Enforced at the one choke point
// every caller-supplied `--run` value passes through (`runDirFor`) so a value
// like `./<id>`, `<id>/`, or `../../outside` can never resolve to a path --
// `join` would otherwise happily walk it outside `.wos/run/` entirely, and a
// `./`-prefixed or trailing-slash id would resolve to the same directory on
// disk while no longer matching `siblingRunIds`' name-based scan, silently
// zeroing out the repair-round cap (Phase D review finding 1).
const RUN_ID_PATTERN = /^[0-9a-f]{12}(-[0-9]+)?$/;

function assertValidRunId(runId: string): void {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new InputError(`invalid run id: ${runId}`);
  }
}

// Exported so src/delivery/verdict.ts can locate sibling run directories
// that share the same brief (see siblingRunIds below) without a second
// copy of the `.wos/run/<id>` path convention. Every caller-supplied id
// reaches a run directory through this function -- `allocateRunId`'s own
// candidates already match RUN_ID_PATTERN by construction, so the check
// below is a no-op for internally generated ids and a hard refusal for
// anything a caller invented.
export function runDirFor(root: string, runId: string): string {
  assertValidRunId(runId);
  return join(root, ...RUN_ROOT_SEGMENTS, runId);
}

// Directory names under `.wos/run/` are the collision space: starting the
// same brief twice must not silently reuse (and overwrite) a prior run's
// evidence, but the name still has to be reproducible -- so the suffix is
// found by walking `-1`, `-2`, ... until one is free on disk, never by
// anything time-based.
function allocateRunId(root: string, briefHex: string): string {
  const base = briefHex.slice(0, 12);
  let candidate = base;
  let suffix = 0;
  while (existsSync(runDirFor(root, candidate))) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  return candidate;
}

function readManifest(dir: string): RunManifest {
  const path = join(dir, MANIFEST_FILE);
  if (!existsSync(path)) {
    return { version: 1, files: [] };
  }
  return JSON.parse(readFileSync(path, 'utf8')) as RunManifest;
}

// manifest.json cannot vouch for its own integrity from inside its own
// bytes -- listing its own hash in itself would describe a file whose
// content includes that description, which cannot be made self-consistent.
// So the manifest's hash is pinned to a sidecar file that lives *outside*
// the directory it verifies -- a sibling of `dir`, not a child of it -- so
// it falls outside both the tampered/unknown scan (which only walks `dir`)
// and outside whatever bytes an agent could rewrite by only touching files
// inside the run directory. Closes Phase E-F review finding 1: the
// reproduced forgery rewrote a candidate file and recomputed its row in
// manifest.json, which left manifest.json internally self-consistent and
// therefore invisible to a check that only compares manifest.json against
// itself. A check against a hash stored somewhere manifest.json's own
// rewrite cannot reach is what catches that.
function manifestSidecarPath(dir: string): string {
  return `${dir}.manifest.sha256`;
}

function writeManifest(dir: string, manifest: RunManifest): void {
  const files = [...manifest.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const content = JSON.stringify({ version: 1, files }, null, 2) + '\n';
  writeFileSync(join(dir, MANIFEST_FILE), content);
  writeFileSync(manifestSidecarPath(dir), sha256Hex(content) + '\n');
}

// The only way kernel content enters a run directory, and the manifest is
// updated in the same call. A direct writeFileSync into `.wos/run/<id>/` is
// a bug even when the bytes are right, because the manifest -- and every
// later verifyManifest call, and therefore the verdict -- would not know
// the file exists. Re-submitting the same relPath replaces its entry rather
// than appending a second one, which is what lets Task 3's "submitting
// twice replaces" requirement fall out of this function for free.
export function writeOwned(dir: string, relPath: string, content: string): void {
  const fullPath = join(dir, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
  const manifest = readManifest(dir);
  const withoutPrior = manifest.files.filter((f) => f.path !== relPath);
  withoutPrior.push({ path: relPath, sha256: sha256Hex(content) });
  writeManifest(dir, { version: 1, files: withoutPrior });
}

// Every candidates/*.json path the manifest currently knows, with the hash
// writeOwned recorded for it -- the one place lint and budget evidence (and
// verdict.ts, re-checking both) go to answer "what candidate bytes were
// actually on disk when this evidence was produced", instead of trusting a
// lint or budget report's own claim about what it examined. Reads through
// the manifest, not the live files, because a live re-hash would just
// re-derive what verifyManifest's `tampered` check already covers -- this
// answers a different question (are these the *current* candidates, not
// are they *unmodified* candidates).
export function manifestCandidateHashes(dir: string): Record<string, string> {
  const manifest = readManifest(dir);
  const hashes: Record<string, string> = {};
  for (const file of manifest.files) {
    if (file.path.startsWith('candidates/')) hashes[file.path] = file.sha256;
  }
  return hashes;
}

export function runStart(options: { briefPath: string; bindingsPath: string }): { runId: string; dir: string } {
  const bindings = loadBindings(options.bindingsPath);
  // Validating the brief here -- not just hashing its bytes -- means a run
  // can never start against evidence that was already broken. Task 5's
  // `delivery validate` only has to catch evidence that stops resolving
  // *after* this point (a file deleted mid-run), which is the distinction
  // spec §4.4 draws between "brief validate" (shape only) and delivery-time
  // evidence resolution.
  const brief = validateBrief(options.briefPath, bindings);
  let briefBytes: string;
  try {
    briefBytes = readFileSync(options.briefPath, 'utf8');
  } catch {
    throw new InputError(`cannot read brief file: ${options.briefPath}`);
  }
  // bindings.jsonc is read a second time here, raw, for its own hash: the
  // `loadBindings` call above already parsed it, but budgets and
  // lint.severity live inline in these bytes and decide two verdict
  // conditions (checkBudget, runLintForRun) -- nothing else pins that a
  // run's evidence was produced against the same bindings a caller now
  // wants to validate against (Phase D review finding 3).
  let bindingsBytes: string;
  try {
    bindingsBytes = readFileSync(options.bindingsPath, 'utf8');
  } catch {
    throw new InputError(`cannot read bindings file: ${options.bindingsPath}`);
  }
  const briefHex = sha256Hex(briefBytes);
  const runId = allocateRunId(bindings.root, briefHex);
  const dir = runDirFor(bindings.root, runId);
  mkdirSync(dir, { recursive: true });
  // Computed now, compared again by Task 5 at validate time -- a pinned
  // hash nobody re-checks is not a pin, per spec §4.4's note on
  // `glossary_version`.
  const glossary = compileGlossary(bindings);
  const meta: RunMeta = {
    runId,
    // The brief's own author-declared `id`, not a hash of its bytes: two
    // revisions of the same brief (a whitespace fix, a comment added) are
    // still the same brief for repair-round accounting purposes, even
    // though they hash differently and so land in a differently-named run
    // directory (Phase D review finding 4).
    briefId: brief.id,
    briefHash: `sha256:${briefHex}`,
    contractHash: null,
    glossaryHash: glossary.hash,
    bindingsHash: `sha256:${sha256Hex(bindingsBytes)}`,
    locales: brief.locales,
  };
  writeOwned(dir, META_FILE, JSON.stringify(meta, null, 2) + '\n');
  return { runId, dir };
}

// The contract is pinned the first time a run sees one -- the first
// `run submit --candidates` call -- and every later reader of a contract
// for this run (a later submission, `budget check`, `delivery validate`)
// is verified against that pin rather than trusted at face value. Mirrors
// how `runStart` pins the brief hash into `meta.json` before any agent
// artefact exists for the run; the gap this closes is that, unlike the
// brief, the contract previously had a `meta.contractHash` field that was
// always null and never written or checked by anything.
export function pinContractHash(dir: string, meta: RunMeta, contractBytes: string): RunMeta {
  const hash = `sha256:${sha256Hex(contractBytes)}`;
  if (meta.contractHash === null) {
    const pinned: RunMeta = { ...meta, contractHash: hash };
    writeOwned(dir, META_FILE, JSON.stringify(pinned, null, 2) + '\n');
    return pinned;
  }
  if (meta.contractHash !== hash) {
    throw new InputError(
      `run ${meta.runId} was pinned to a different contract at first submission; refusing a mismatched contract`,
    );
  }
  return meta;
}

// The brief is pinned unconditionally at `run start` (unlike the contract,
// which is only pinned once a run has seen one) -- so any later reader that
// parameterises kernel-produced evidence from a `--brief` file (componentType
// for `runLintForRun`, componentType and budgets for `checkBudget`, the
// contract's own brief_id check for `submitCandidates`) must refuse a brief
// whose bytes disagree with that pin, not merely trust that the file parses.
// Without this, a fake brief identical to the real one except for
// `component_type` can retarget which budget entry governs a run's
// candidates while `delivery validate`'s own `brief/matches-run` condition,
// run against the *real* brief, still reads clean (Phase D review finding 2).
export function assertBriefMatchesRun(meta: RunMeta, briefPath: string): void {
  let bytes: string;
  try {
    bytes = readFileSync(briefPath, 'utf8');
  } catch {
    throw new InputError(`cannot read brief file: ${briefPath}`);
  }
  const hash = `sha256:${sha256Hex(bytes)}`;
  if (hash !== meta.briefHash) {
    throw new InputError(
      `run ${meta.runId} was started from a different brief; refusing evidence produced against a mismatched brief`,
    );
  }
}

// Mirrors assertBriefMatchesRun, for the same reason: `checkBudget` and
// `runLintForRun` read `bindings.budgets` and `bindings.lint.severity`
// straight off whatever `--bindings` file is passed, and those two fields
// decide verdict conditions (Phase D review finding 3). Without this, editing
// bindings.jsonc between `run start` and a later `lint`/`budget check` call
// silently changes what counts as evidence for a run already in progress.
export function assertBindingsMatchesRun(meta: RunMeta, bindingsPath: string): void {
  let bytes: string;
  try {
    bytes = readFileSync(bindingsPath, 'utf8');
  } catch {
    throw new InputError(`cannot read bindings file: ${bindingsPath}`);
  }
  const hash = `sha256:${sha256Hex(bytes)}`;
  if (hash !== meta.bindingsHash) {
    throw new InputError(
      `run ${meta.runId} was started from different bindings; refusing evidence produced against mismatched bindings`,
    );
  }
}

function readMeta(dir: string): RunMeta {
  const path = join(dir, META_FILE);
  if (!existsSync(path)) {
    throw new InputError(`run directory missing ${META_FILE}: ${dir}`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as RunMeta;
}

// Every regular file under `dir` except the manifest itself -- the manifest
// cannot list its own hash without describing itself, so it is the one path
// excluded from both the tampered and unknown checks by construction.
function listFilesRecursive(dir: string, base: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const full = join(base, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(dir, full));
      continue;
    }
    const relPath = relative(dir, full).split(sep).join('/');
    if (relPath === MANIFEST_FILE) continue;
    out.push(relPath);
  }
  return out;
}

export function verifyManifest(dir: string): ManifestVerification {
  const manifest = readManifest(dir);
  const known = new Set(manifest.files.map((f) => f.path));
  const tampered: string[] = [];
  const missing: string[] = [];
  for (const file of manifest.files) {
    const fullPath = join(dir, file.path);
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      missing.push(file.path);
      continue;
    }
    if (sha256Hex(readFileSync(fullPath, 'utf8')) !== file.sha256) {
      tampered.push(file.path);
    }
  }
  // manifest.json itself is checked against the sidecar hash written
  // alongside it (see manifestSidecarPath) -- a missing or mismatched
  // sidecar is reported the same way any other tampered file is, since a
  // manifest.json that disagrees with its own pinned hash is exactly what
  // "tampered" means. A run that has never had writeOwned called yet (no
  // manifest.json on disk) has nothing to check.
  const manifestPath = join(dir, MANIFEST_FILE);
  if (existsSync(manifestPath)) {
    const actualHash = sha256Hex(readFileSync(manifestPath, 'utf8'));
    const sidecarPath = manifestSidecarPath(dir);
    const sidecarHash = existsSync(sidecarPath) ? readFileSync(sidecarPath, 'utf8').trim() : null;
    if (sidecarHash !== actualHash) {
      tampered.push(MANIFEST_FILE);
    }
  }
  const present = existsSync(dir) ? listFilesRecursive(dir, dir) : [];
  const unknown = present.filter((relPath) => !known.has(relPath)).sort();
  return {
    ok: tampered.length === 0 && unknown.length === 0 && missing.length === 0,
    tampered: [...new Set(tampered)].sort(),
    unknown,
    missing: missing.sort(),
  };
}

export function runStatus(runId: string, root: string): RunStatus {
  const dir = runDirFor(root, runId);
  if (!existsSync(dir)) {
    throw new InputError(`run not found: ${runId}`);
  }
  return {
    runId,
    dir,
    meta: readMeta(dir),
    manifest: verifyManifest(dir),
  };
}

// Every run id under `.wos/run/` whose meta.json pins the same `briefId` as
// `runId`'s own -- i.e. every run ever started against that brief, by its
// author-declared identity, regardless of which byte-exact revision of the
// brief file each run happened to read. `delivery validate`'s repair-round
// cap (spec §4.5) is meant to bound how many times a brief gets relinted,
// not how many times any one run directory happens to have been opened, nor
// how many times the brief file was re-saved with a trivial byte change in
// between -- matching on the directory-name hash prefix let the cap reset
// for free by restarting a fresh run on a semantically identical brief
// (Phase D review finding 8), since `run start` derives the run id from
// `sha256(brief bytes)`, not from `briefId`. A sibling directory whose
// meta.json cannot be read (corrupt, or from a run predating this field) is
// skipped rather than crashing the scan -- it simply cannot be proven to
// share this brief.
export function siblingRunIds(root: string, runId: string): string[] {
  const runsRoot = join(root, ...RUN_ROOT_SEGMENTS);
  if (!existsSync(runsRoot)) return [];
  const briefId = readMeta(runDirFor(root, runId)).briefId;
  return readdirSync(runsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => {
      try {
        return readMeta(join(runsRoot, entry.name)).briefId === briefId;
      } catch {
        return false;
      }
    })
    .map((entry) => entry.name)
    .sort();
}
