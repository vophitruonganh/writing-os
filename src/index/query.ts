import { tokenize } from '../corpus/tokenize.ts';
import { makeEnvelope, type Envelope } from '../envelope.ts';
import { openDbReadOnly } from './schema.ts';
import { jaccard } from './similarity.ts';

type StringRow = {
  id: number;
  product: string;
  locale: string;
  file: string;
  key: string;
  text: string;
};

export function queryTerm(dbPath: string, term: string): Envelope {
  const tokens = tokenize(term);
  const db = openDbReadOnly(dbPath);
  try {
    if (tokens.length === 0) {
      return makeEnvelope('index query', [], { term, occurrences: [] });
    }
    const placeholders = tokens.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT s.id, s.product, s.locale, s.file, s.key, s.text
         FROM strings s
         WHERE s.id IN (
           SELECT string_id FROM tokens WHERE token IN (${placeholders})
           GROUP BY string_id HAVING COUNT(DISTINCT token) = ?
         )
         ORDER BY s.locale, s.file, s.key`,
      )
      .all(...tokens, tokens.length) as StringRow[];
    return makeEnvelope('index query', [], {
      term: tokens.join(' '),
      count: rows.length,
      occurrences: rows.map((r) => ({
        product: r.product,
        locale: r.locale,
        file: r.file,
        key: r.key,
        text: r.text,
      })),
    });
  } finally {
    db.close();
  }
}

export function querySimilar(dbPath: string, text: string, threshold: number): Envelope {
  const needle = new Set(tokenize(text));
  const db = openDbReadOnly(dbPath);
  try {
    const rows = db
      .prepare('SELECT id, product, locale, file, key, text FROM strings ORDER BY id')
      .all() as StringRow[];
    const matches = rows
      .map((row) => ({ row, score: jaccard(needle, new Set(tokenize(row.text))) }))
      .filter((m) => m.score >= threshold && m.row.text !== text)
      .sort((a, b) => b.score - a.score || a.row.key.localeCompare(b.row.key))
      .map((m) => ({
        product: m.row.product,
        locale: m.row.locale,
        file: m.row.file,
        key: m.row.key,
        text: m.row.text,
        score: Number(m.score.toFixed(4)),
      }));
    return makeEnvelope('index query', [], { threshold, count: matches.length, matches });
  } finally {
    db.close();
  }
}
