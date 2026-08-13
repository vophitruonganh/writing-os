import { DatabaseSync } from 'node:sqlite';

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
  for (const name of Object.keys(componentMap).sort()) {
    if (keyMatchesGlob(componentMap[name]!, key)) return name;
  }
  return null;
}
