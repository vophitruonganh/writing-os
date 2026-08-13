// The brief is product truth: what happened, what state the user is in, and
// how they recover -- written by a human or an agent before any copy exists.
// Spec §4.4 dropped `system_behavior_verified` for exactly the reason
// spec principle 1 exists: a boolean an agent writes about its own claim is
// not evidence. What replaced it is `evidence_refs`, and this module is the
// only place that decides whether one resolves -- a file that exists under
// `bindings.root`, or a string matching one of `bindings.evidenceRefPatterns`
// (tickets in an external tracker have no path in the repo to point at).
// Nothing here reads the *content* of an evidence ref, only whether it
// resolves; per spec §4.4, that is the kernel's whole job.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { parseJsonc } from '../config/jsonc.ts';
import { InputError } from '../errors.ts';
import { isKnownComponentType } from '../context/packet.ts';

export type ProductTruth = {
  whatHappened: string;
  userState: string;
  recoveryPath: string;
};

export type Brief = {
  id: string;
  componentType: string;
  product: string;
  surface: string;
  productTruth: ProductTruth;
  locales: string[];
  evidenceRefs: string[];
};

export function validateBrief(path: string, bindings: Bindings): Brief {
  const raw = readJsonRecord(path, 'brief');
  const id = requireNonEmptyString(raw, 'id', path);
  const componentType = requireNonEmptyString(raw, 'component_type', path);
  if (!isKnownComponentType(bindings, componentType)) {
    throw new InputError(`${path}: unknown component type: ${componentType}`);
  }
  return {
    id,
    componentType,
    product: requireNonEmptyString(raw, 'product', path),
    surface: requireNonEmptyString(raw, 'surface', path),
    productTruth: requireProductTruth(raw.product_truth, path),
    locales: requireLocales(raw.locales, path, bindings),
    evidenceRefs: requireEvidenceRefs(raw.evidence_refs, path, bindings),
  };
}

// Shared with src/delivery/contract.ts: both files are hand-written JSON a
// human or agent authors, read through the same JSONC parser bindings.jsonc
// already uses (comments in a hand-edited brief are as reasonable as
// comments in a hand-edited bindings file), and both need the same
// "couldn't even read this file" error shape.
export function readJsonRecord(path: string, kind: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new InputError(`cannot read ${kind} file: ${path}`);
  }
  return parseJsonc<Record<string, unknown>>(raw, path);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function requireNonEmptyString(raw: Record<string, unknown>, field: string, path: string): string {
  const value = raw[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new InputError(`${path}: ${field} must be a non-empty string`);
  }
  return value;
}

// Shared with contract.ts: a contract's `locales` needs the exact same
// "non-empty array, every entry a locale the product actually configured"
// check a brief's `locales` needs. Two copies of "is this locale real" is
// the multiple-authority failure this project treats as its most dangerous
// class of bug.
export function requireLocales(value: unknown, path: string, bindings: Bindings): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((l) => typeof l !== 'string')) {
    throw new InputError(`${path}: locales must be a non-empty array of strings`);
  }
  const locales = value as string[];
  const known = new Set(bindings.locales);
  for (const locale of locales) {
    if (!known.has(locale)) {
      throw new InputError(`${path}: locale not configured in bindings: ${locale}`);
    }
  }
  return locales;
}

function requireProductTruth(value: unknown, path: string): ProductTruth {
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: product_truth must be an object`);
  }
  return {
    whatHappened: requireNonEmptyString(value, 'what_happened', path),
    userState: requireNonEmptyString(value, 'user_state', path),
    recoveryPath: requireNonEmptyString(value, 'recovery_path', path),
  };
}

function requireEvidenceRefs(value: unknown, path: string, bindings: Bindings): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((r) => typeof r !== 'string' || r.length === 0)) {
    throw new InputError(`${path}: evidence_refs must be a non-empty array of non-empty strings`);
  }
  const refs = value as string[];
  const patterns = bindings.evidenceRefPatterns.map((source) => new RegExp(source));
  for (const ref of refs) {
    const resolvesAsFile = existsSync(join(bindings.root, ref));
    const resolvesAsPattern = patterns.some((pattern) => pattern.test(ref));
    if (!resolvesAsFile && !resolvesAsPattern) {
      throw new InputError(`${path}: evidence_refs entry does not resolve to a file or a configured pattern: ${ref}`);
    }
  }
  return refs;
}
