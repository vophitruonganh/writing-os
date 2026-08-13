import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { InputError } from '../errors.ts';
import { flattenJson } from './flatten.ts';
import { expandPattern, substituteLocale } from './glob.ts';

export type StringRecord = {
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
};

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function readCorpus(bindings: Bindings): StringRecord[] {
  const records: StringRecord[] = [];
  for (const source of bindings.i18n) {
    if (source.path.includes('**')) {
      throw new InputError(`i18n path pattern does not support **: ${source.path}`);
    }
    if (!source.path.includes('{locale}') && bindings.locales.length > 1) {
      throw new InputError(`i18n path pattern must contain {locale} when locales.length > 1: ${source.path}`);
    }
    // A typo'd or moved path (e.g. "loclaes/{locale}/*.json") must not read
    // as an empty layer: expandPattern silently returns [] for a directory
    // that does not exist, and without this guard that flows all the way
    // through to a green `wos lint` on zero strings.
    let matchedFiles = 0;
    for (const locale of bindings.locales) {
      const pattern = substituteLocale(source.path, locale);
      for (const absolute of expandPattern(bindings.root, pattern)) {
        matchedFiles++;
        const file = relative(bindings.root, absolute);
        let parsed: unknown;
        try {
          parsed = JSON.parse(readFileSync(absolute, 'utf8'));
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new InputError(`cannot parse ${file}: ${detail}`);
        }
        for (const kv of flattenJson(parsed)) {
          records.push({ product: bindings.product, locale, file, key: kv.key, text: kv.text });
        }
      }
    }
    if (matchedFiles === 0) {
      throw new InputError(`i18n source matched no files: ${source.path}`);
    }
  }
  records.sort(
    (a, b) =>
      byCodeUnit(a.locale, b.locale) ||
      byCodeUnit(a.file, b.file) ||
      byCodeUnit(a.key, b.key),
  );
  return records;
}
