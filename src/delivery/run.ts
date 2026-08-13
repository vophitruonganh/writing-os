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
// (§4.5): an agent determined enough could rewrite manifest.json itself,
// since the manifest cannot list its own hash without describing itself.
// The layer that makes that forgery worthless is outside the kernel -- CI
// re-running `wos lint` independently on the MR, per spec §3.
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
  briefHash: string;
  contractHash: string | null;
  glossaryHash: string;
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

function runDirFor(root: string, runId: string): string {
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

function writeManifest(dir: string, manifest: RunManifest): void {
  const files = [...manifest.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify({ version: 1, files }, null, 2) + '\n');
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
    briefHash: `sha256:${briefHex}`,
    contractHash: null,
    glossaryHash: glossary.hash,
    locales: brief.locales,
  };
  writeOwned(dir, META_FILE, JSON.stringify(meta, null, 2) + '\n');
  return { runId, dir };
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
  const present = existsSync(dir) ? listFilesRecursive(dir, dir) : [];
  const unknown = present.filter((relPath) => !known.has(relPath)).sort();
  return {
    ok: tampered.length === 0 && unknown.length === 0 && missing.length === 0,
    tampered: tampered.sort(),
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
