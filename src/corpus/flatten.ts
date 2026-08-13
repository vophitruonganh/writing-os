export type KeyValue = { key: string; text: string };

function collect(value: unknown, prefix: string): KeyValue[] {
  if (typeof value === 'string') {
    return prefix === '' ? [] : [{ key: prefix, text: value }];
  }
  if (value === null || typeof value !== 'object') return [];
  const out: KeyValue[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      out.push(...collect(item, prefix === '' ? String(i) : `${prefix}.${i}`));
    });
    return out;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    out.push(...collect(record[key], prefix === '' ? key : `${prefix}.${key}`));
  }
  return out;
}

// Sorted by the emitted dot-path itself (not merely level-by-level, which is
// insertion-order-independent but not globally sorted — e.g. 'a-b' < 'a.b').
export function flattenJson(value: unknown, prefix = ''): KeyValue[] {
  return collect(value, prefix).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
