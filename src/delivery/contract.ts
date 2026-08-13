// A contract is the brief after grounding: the structure the copy must
// follow, the budget it must fit, and the glossary version it was written
// against. Spec §4.4's `glossary_version` is only meaningful if the kernel
// later recomputes and compares it (src/delivery/verdict.ts, Task 5) --
// pinning a value nobody checks again is not pinning. This module only
// validates shape and the one relationship a contract must have with the
// brief it was derived from: `brief_id` must actually name that brief.
import type { Bindings } from '../config/bindings.ts';
import { InputError } from '../errors.ts';
import type { Brief } from './brief.ts';
import { isPlainObject, readJsonRecord, requireLocales, requireNonEmptyString, validateBrief } from './brief.ts';

export type LengthBudget = { charsMax: number };
export type ContractTone = { context: string; register: string };

export type Contract = {
  briefId: string;
  structureContract: string[];
  lengthBudget: LengthBudget;
  tone: ContractTone;
  glossaryVersion: string;
  locales: string[];
  forbidden: string[];
};

export function validateContract(options: {
  contractPath: string;
  briefPath: string;
  bindings: Bindings;
}): { contract: Contract; brief: Brief } {
  const { contractPath, briefPath, bindings } = options;
  // Validating the referenced brief here, rather than trusting a `brief_id`
  // string the contract merely asserts, is the same principle Task 1's
  // brief validator applies to evidence_refs: a claim about another artefact
  // is worth nothing until the kernel resolves it itself.
  const brief = validateBrief(briefPath, bindings);
  const raw = readJsonRecord(contractPath, 'contract');

  const briefId = requireNonEmptyString(raw, 'brief_id', contractPath);
  if (briefId !== brief.id) {
    throw new InputError(
      `${contractPath}: brief_id "${briefId}" does not match ${briefPath}'s id "${brief.id}"`,
    );
  }

  const contract: Contract = {
    briefId,
    structureContract: requireStructureContract(raw.structure_contract, contractPath),
    lengthBudget: requireLengthBudget(raw.length_budget, contractPath),
    tone: requireTone(raw.tone, contractPath),
    glossaryVersion: requireNonEmptyString(raw, 'glossary_version', contractPath),
    locales: requireLocales(raw.locales, contractPath, bindings),
    forbidden: optionalStringArray(raw.forbidden, contractPath, 'forbidden'),
  };
  // A contract that narrows the brief's own locale list is how a run for a
  // two-locale brief could otherwise qualify on candidates for one locale
  // (Phase D review finding 2): `delivery validate` no longer trusts a
  // contract's `locales` field at all (it reads meta.json's kernel-recorded
  // set instead), but this check still matters at submit/budget time, where
  // the contract governs which locales are even accepted.
  const missingFromContract = brief.locales.filter((locale) => !contract.locales.includes(locale));
  if (missingFromContract.length > 0) {
    throw new InputError(
      `${contractPath}: locales must be a superset of ${briefPath}'s locales; missing ${missingFromContract.join(', ')}`,
    );
  }
  return { contract, brief };
}

function requireStructureContract(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((s) => typeof s !== 'string' || s.length === 0)) {
    throw new InputError(`${path}: structure_contract must be a non-empty array of non-empty strings`);
  }
  return value as string[];
}

function requireLengthBudget(value: unknown, path: string): LengthBudget {
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: length_budget must be an object`);
  }
  const charsMax = value.chars_max;
  if (typeof charsMax !== 'number' || !Number.isInteger(charsMax) || charsMax <= 0) {
    throw new InputError(`${path}: length_budget.chars_max must be a positive integer`);
  }
  return { charsMax };
}

function requireTone(value: unknown, path: string): ContractTone {
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: tone must be an object`);
  }
  return {
    context: requireNonEmptyString(value, 'context', path),
    register: requireNonEmptyString(value, 'register', path),
  };
}

function optionalStringArray(value: unknown, path: string, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((s) => typeof s !== 'string')) {
    throw new InputError(`${path}: ${field} must be an array of strings`);
  }
  return value as string[];
}
