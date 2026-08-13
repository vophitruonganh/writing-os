import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { InputError } from '../errors.ts';
import { parseJsonc } from './jsonc.ts';

export type I18nSource = { path: string; format: 'flat-json' | 'nested-json' };

export type Bindings = {
  product: string;
  locales: string[];
  i18n: I18nSource[];
  componentMap: Record<string, string>;
  budgets: Record<string, number>;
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
    componentMap: (parsed.componentMap ?? {}) as Record<string, string>,
    budgets: (parsed.budgets ?? {}) as Record<string, number>,
    root: dirname(dirname(path)),
  };
}
