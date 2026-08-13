import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { InputError } from '../errors.ts';
import { parseJsonc } from './jsonc.ts';

export type I18nSource = { path: string; format: 'flat-json' | 'nested-json' };

export type GlossarySection = { layers: string[] };

export type Bindings = {
  product: string;
  locales: string[];
  i18n: I18nSource[];
  componentMap: Record<string, string>;
  budgets: Record<string, number>;
  glossary: GlossarySection;
  root: string;
};

const FORMATS = new Set(['flat-json', 'nested-json']);

export function loadBindings(path: string): Bindings {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new InputError(`cannot read bindings file: ${path}`);
  }
  const parsed = parseJsonc<Record<string, unknown>>(raw, path);

  const product = parsed.product;
  if (typeof product !== 'string' || product.length === 0) {
    throw new InputError(`${path}: product must be a non-empty string`);
  }

  const locales = parsed.locales;
  if (!Array.isArray(locales) || locales.length === 0 || locales.some((l) => typeof l !== 'string')) {
    throw new InputError(`${path}: locales must be a non-empty array of strings`);
  }

  const sources = parsed.i18n;
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new InputError(`${path}: i18n must be a non-empty array`);
  }
  const i18n: I18nSource[] = sources.map((entry, i) => {
    const item = entry as Record<string, unknown>;
    if (typeof item.path !== 'string' || item.path.length === 0) {
      throw new InputError(`${path}: i18n[${i}].path must be a non-empty string`);
    }
    if (typeof item.format !== 'string' || !FORMATS.has(item.format)) {
      throw new InputError(`${path}: i18n[${i}].format must be flat-json or nested-json`);
    }
    return { path: item.path, format: item.format as I18nSource['format'] };
  });

  return {
    product,
    locales: [...(locales as string[])].sort(),
    i18n,
    componentMap: asStringRecord(parsed.componentMap, path, 'componentMap'),
    budgets: asNumberRecord(parsed.budgets, path, 'budgets'),
    glossary: asGlossarySection(parsed.glossary, path),
    root: dirname(dirname(path)),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asStringRecord(value: unknown, path: string, field: string): Record<string, string> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: ${field} must be an object`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      throw new InputError(`${path}: ${field}.${key} must be a string`);
    }
  }
  return value as Record<string, string>;
}

function asGlossarySection(value: unknown, path: string): GlossarySection {
  if (value === undefined) return { layers: [] };
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: glossary must be an object`);
  }
  const layers = value.layers;
  if (layers === undefined) return { layers: [] };
  if (!Array.isArray(layers) || layers.some((l) => typeof l !== 'string' || l.length === 0)) {
    throw new InputError(`${path}: glossary.layers must be an array of non-empty strings`);
  }
  return { layers: [...(layers as string[])] };
}

function asNumberRecord(value: unknown, path: string, field: string): Record<string, number> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new InputError(`${path}: ${field} must be an object`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      throw new InputError(`${path}: ${field}.${key} must be a number`);
    }
  }
  return value as Record<string, number>;
}
