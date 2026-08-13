export type KeyValue = { key: string; text: string };

export function flattenJson(value: unknown, prefix = ''): KeyValue[] {
  if (typeof value === 'string') {
    return prefix === '' ? [] : [{ key: prefix, text: value }];
  }
  if (value === null || typeof value !== 'object') return [];
  const out: KeyValue[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      out.push(...flattenJson(item, prefix === '' ? String(i) : `${prefix}.${i}`));
    });
    return out;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    out.push(...flattenJson(record[key], prefix === '' ? key : `${prefix}.${key}`));
  }
  return out;
}
