import { loadBindings } from '../config/bindings.ts';
import { placeholderNames } from '../corpus/placeholder.ts';
import { tokenize } from '../corpus/tokenize.ts';
import { makeEnvelope, type Envelope, type Finding } from '../envelope.ts';
import { InputError } from '../errors.ts';
import { openDbReadOnly } from './schema.ts';
import { clusterDocs } from './similarity.ts';

// How many texts of an oversized cluster to quote in the report. The full key
// list is always kept; this only bounds what a human reads at a glance.
const OVERSIZED_SAMPLE_SIZE = 3;

export const DEFAULT_MAX_CLUSTER_SIZE = 8;

type Row = {
  id: number;
  locale: string;
  file: string;
  key: string;
  text: string;
  char_len: number;
  component_type: string | null;
};

export type NearDuplicateCluster = {
  locale: string;
  variants: { key: string; file: string; text: string; occurrences: number }[];
  proposedCanonical: string;
};

export type OversizedCluster = {
  locale: string;
  size: number;
  distinctTexts: number;
  keys: string[];
  sample: { key: string; text: string }[];
};

// The same text under several keys in one locale. There is no canonical to
// pick -- the strings are already identical -- so this is mechanical
// consolidation, not a ratification decision, and it is reported separately
// from nearDuplicates for exactly that reason.
export type ExactDuplicate = {
  locale: string;
  text: string;
  keys: string[];
};

export type ReportModel = {
  product: string;
  strings: number;
  exactDuplicates: ExactDuplicate[];
  nearDuplicates: NearDuplicateCluster[];
  oversizedClusters: OversizedCluster[];
  missingLocale: { key: string; presentIn: string[]; missingIn: string[] }[];
  missingVariables: { key: string; variable: string; presentIn: string; missingIn: string }[];
  lengthOutliers: {
    key: string;
    locale: string;
    componentType: string;
    charLen: number;
    budget: number;
  }[];
  lengthRatios: { key: string; ratio: number; base: string; other: string }[];
};

export function buildReport(
  dbPath: string,
  bindingsPath: string,
  threshold: number,
  dfCutoff: number,
  maxClusterSize: number = DEFAULT_MAX_CLUSTER_SIZE,
): { envelope: Envelope; model: ReportModel } {
  if (!Number.isInteger(maxClusterSize) || maxClusterSize < 1) {
    throw new InputError(`max cluster size must be an integer >= 1, got ${maxClusterSize}`);
  }
  const bindings = loadBindings(bindingsPath);
  const db = openDbReadOnly(dbPath);
  let rows: Row[];
  let product: string;
  try {
    // A merged multi-product index (src/index/merge.ts) writes a 'products'
    // meta row instead of 'product', and every table below is keyed on `key`
    // alone -- two products sharing a key would silently collide (last row
    // wins), hiding real findings like a locale one product has and another
    // is missing. Refuse outright rather than report something wrong: single-
    // product reporting is the only shape this function's tables support.
    const productsMeta = db.prepare('SELECT v FROM meta WHERE k = ?').get('products') as
      | { v: string }
      | undefined;
    if (productsMeta !== undefined) {
      throw new InputError(
        `index report does not support a merged multi-product index (products: ${productsMeta.v}): rebuild with a single --bindings`,
      );
    }
    rows = db
      .prepare(
        'SELECT id, locale, file, key, text, char_len, component_type FROM strings ORDER BY id',
      )
      .all() as Row[];
    const meta = db.prepare('SELECT v FROM meta WHERE k = ?').get('product') as
      | { v: string }
      | undefined;
    product = meta?.v ?? bindings.product;
  } finally {
    db.close();
  }

  const byId = new Map(rows.map((r) => [r.id, r]));
  const textCounts = new Map<string, number>();
  for (const row of rows) {
    const composite = `${row.locale}\0${row.text}`;
    textCounts.set(composite, (textCounts.get(composite) ?? 0) + 1);
  }

  // Built from the rows directly rather than from clusterDocs: a group whose
  // members all share one text has `distinctTexts < 2` and is dropped from the
  // cluster loop below as having nothing to ratify, which is true of the
  // *decision* and false of the *finding*.
  const exactDuplicates: ExactDuplicate[] = [];
  const byLocaleText = new Map<string, string[]>();
  for (const row of rows) {
    const composite = `${row.locale}\0${row.text}`;
    const keys = byLocaleText.get(composite);
    if (keys === undefined) byLocaleText.set(composite, [row.key]);
    else keys.push(row.key);
  }
  for (const composite of [...byLocaleText.keys()].sort()) {
    const keys = byLocaleText.get(composite)!;
    if (keys.length < 2) continue;
    const [locale, text] = composite.split('\0') as [string, string];
    exactDuplicates.push({ locale, text, keys: [...keys].sort() });
  }

  const nearDuplicates: NearDuplicateCluster[] = [];
  const oversizedClusters: OversizedCluster[] = [];
  for (const locale of bindings.locales) {
    const docs = rows
      .filter((r) => r.locale === locale)
      .map((r) => ({ id: r.id, tokens: tokenize(r.text) }));
    for (const cluster of clusterDocs(docs, threshold, dfCutoff)) {
      const variants = cluster
        .map((id) => byId.get(id)!)
        .map((r) => ({
          key: r.key,
          file: r.file,
          text: r.text,
          occurrences: textCounts.get(`${r.locale}\0${r.text}`) ?? 1,
        }))
        .sort((a, b) => b.occurrences - a.occurrences || a.text.localeCompare(b.text));
      const distinctTexts = new Set(variants.map((v) => v.text)).size;
      if (distinctTexts < 2) continue;
      // Clustering joins members transitively, so a chain of pairwise-similar
      // strings can grow far past what anyone can ratify in one sitting. Route
      // those to their own section rather than letting one runaway cluster
      // drown the table people are supposed to read.
      if (variants.length > maxClusterSize) {
        oversizedClusters.push({
          locale,
          size: variants.length,
          distinctTexts,
          keys: variants.map((v) => v.key).sort(),
          sample: variants
            .slice(0, OVERSIZED_SAMPLE_SIZE)
            .map((v) => ({ key: v.key, text: v.text })),
        });
        continue;
      }
      nearDuplicates.push({ locale, variants, proposedCanonical: variants[0]!.text });
    }
  }

  const keyLocales = new Map<string, Set<string>>();
  for (const row of rows) {
    const set = keyLocales.get(row.key);
    if (set === undefined) keyLocales.set(row.key, new Set([row.locale]));
    else set.add(row.locale);
  }
  const missingLocale = [...keyLocales.entries()]
    .map(([key, present]) => ({
      key,
      presentIn: [...present].sort(),
      missingIn: bindings.locales.filter((l) => !present.has(l)),
    }))
    .filter((entry) => entry.missingIn.length > 0)
    .sort((a, b) => a.key.localeCompare(b.key));

  const byKeyLocale = new Map<string, Row>();
  for (const row of rows) byKeyLocale.set(`${row.key}\0${row.locale}`, row);
  const missingVariables: ReportModel['missingVariables'] = [];
  for (const key of [...keyLocales.keys()].sort()) {
    for (const base of bindings.locales) {
      const baseRow = byKeyLocale.get(`${key}\0${base}`);
      if (baseRow === undefined) continue;
      const baseVars = placeholderNames(baseRow.text);
      for (const other of bindings.locales) {
        if (other === base) continue;
        const otherRow = byKeyLocale.get(`${key}\0${other}`);
        if (otherRow === undefined) continue;
        const otherVars = placeholderNames(otherRow.text);
        for (const variable of [...baseVars].sort()) {
          if (!otherVars.has(variable)) {
            missingVariables.push({ key, variable, presentIn: base, missingIn: other });
          }
        }
      }
    }
  }

  const lengthOutliers = rows
    .filter((r) => r.component_type !== null && bindings.budgets[r.component_type] !== undefined)
    .filter((r) => r.char_len > bindings.budgets[r.component_type!]!)
    .map((r) => ({
      key: r.key,
      locale: r.locale,
      componentType: r.component_type!,
      charLen: r.char_len,
      budget: bindings.budgets[r.component_type!]!,
    }))
    .sort((a, b) => a.key.localeCompare(b.key) || a.locale.localeCompare(b.locale));

  const base = bindings.locales[0]!;
  const lengthRatios: ReportModel['lengthRatios'] = [];
  for (const key of [...keyLocales.keys()].sort()) {
    const baseRow = byKeyLocale.get(`${key}\0${base}`);
    if (baseRow === undefined || baseRow.char_len === 0) continue;
    for (const other of bindings.locales) {
      if (other === base) continue;
      const otherRow = byKeyLocale.get(`${key}\0${other}`);
      if (otherRow === undefined) continue;
      lengthRatios.push({
        key,
        ratio: Number((otherRow.char_len / baseRow.char_len).toFixed(3)),
        base,
        other,
      });
    }
  }

  const model: ReportModel = {
    product,
    strings: rows.length,
    exactDuplicates,
    nearDuplicates,
    oversizedClusters,
    missingLocale,
    missingVariables,
    lengthOutliers,
    lengthRatios,
  };

  const findings: Finding[] = [
    ...exactDuplicates.map((d) => ({
      rule: 'corpus/exact-duplicate',
      severity: 'warn' as const,
      message: d.text,
      locale: d.locale,
      data: { keys: d.keys },
    })),
    ...nearDuplicates.map((c) => ({
      rule: 'corpus/near-duplicate',
      severity: 'warn' as const,
      message: c.proposedCanonical,
      locale: c.locale,
      data: { variants: c.variants.map((v) => v.key) },
    })),
    ...oversizedClusters.map((c) => ({
      rule: 'corpus/oversized-cluster',
      severity: 'warn' as const,
      message: `${c.size}`,
      locale: c.locale,
      data: { distinctTexts: c.distinctTexts, keys: c.keys },
    })),
    ...missingLocale.map((m) => ({
      rule: 'corpus/missing-locale',
      severity: 'warn' as const,
      message: m.key,
      key: m.key,
      data: { missingIn: m.missingIn },
    })),
    ...missingVariables.map((m) => ({
      rule: 'corpus/missing-variable',
      severity: 'warn' as const,
      message: m.variable,
      key: m.key,
      locale: m.missingIn,
    })),
    ...lengthOutliers.map((o) => ({
      rule: 'corpus/over-budget',
      severity: 'warn' as const,
      message: `${o.charLen}/${o.budget}`,
      key: o.key,
      locale: o.locale,
      data: { componentType: o.componentType },
    })),
  ];

  return {
    envelope: makeEnvelope('index report', findings, {
      product,
      strings: rows.length,
      threshold,
      dfCutoff,
      maxClusterSize,
    }),
    model,
  };
}
