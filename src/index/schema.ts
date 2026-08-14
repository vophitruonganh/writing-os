import { DatabaseSync } from 'node:sqlite';
import { InputError } from '../errors.ts';

export const DDL = `
DROP TABLE IF EXISTS strings;
DROP TABLE IF EXISTS tokens;
DROP TABLE IF EXISTS meta;
CREATE TABLE strings (
  id INTEGER PRIMARY KEY,
  product TEXT NOT NULL,
  locale TEXT NOT NULL,
  file TEXT NOT NULL,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  char_len INTEGER NOT NULL,
  component_type TEXT
);
CREATE INDEX idx_strings_key ON strings(key);
CREATE INDEX idx_strings_locale ON strings(locale);
CREATE INDEX idx_strings_product ON strings(product);
CREATE TABLE tokens (
  string_id INTEGER NOT NULL,
  token TEXT NOT NULL
);
CREATE INDEX idx_tokens_token ON tokens(token);
CREATE INDEX idx_tokens_string ON tokens(string_id);
CREATE TABLE meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
`;

export function openDb(path: string): DatabaseSync {
  return new DatabaseSync(path);
}

// `node:sqlite` creates the file at `path` the moment a writable connection
// opens one that does not exist yet -- fine for build.ts/merge.ts, which mean
// to create a db, but wrong for every read path (query.ts, report.ts, and the
// MCP server's corpus_search), which spec §4.2/§6 both promise never write to
// disk. `readOnly: true` refuses instead of creating, so a caller with a
// typo'd or client-supplied path gets an error, not a new empty database.
export function openDbReadOnly(path: string): DatabaseSync {
  try {
    return new DatabaseSync(path, { readOnly: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new InputError(`cannot open index read-only: ${path}: ${message}`);
  }
}

export function createSchema(db: DatabaseSync): void {
  db.exec(DDL);
}

export function keyMatchesGlob(pattern: string, key: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.split('*').join('.*')}$`).test(key);
}

export function resolveComponentType(
  componentMap: Record<string, string>,
  key: string,
): string | null {
  const matches = Object.keys(componentMap)
    .filter((name) => keyMatchesGlob(componentMap[name]!, key))
    .sort();
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0]!;

  // Rank by specificity: fewest wildcards first, then longest literal
  // (non-wildcard) text, so an exact or near-exact pattern always beats a
  // catch-all regardless of which component name sorts first.
  const specificity = (name: string): [number, number] => {
    const pattern = componentMap[name]!;
    const wildcards = (pattern.match(/\*/g) ?? []).length;
    const literalLength = pattern.replace(/\*/g, '').length;
    return [wildcards, -literalLength];
  };
  const ranked = [...matches].sort((x, y) => {
    const [xWildcards, xNegLiteral] = specificity(x);
    const [yWildcards, yNegLiteral] = specificity(y);
    return xWildcards - yWildcards || xNegLiteral - yNegLiteral;
  });
  const [best, runnerUp] = ranked;
  if (
    runnerUp !== undefined &&
    specificity(best!).toString() === specificity(runnerUp).toString()
  ) {
    throw new InputError(
      `ambiguous componentMap: "${key}" matches both "${best}" and "${runnerUp}" with equal specificity`,
    );
  }
  return best!;
}
