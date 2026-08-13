export type SimilarityDoc = { id: number; tokens: string[] };

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const token of small) if (large.has(token)) intersection++;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function candidatePairs(docs: SimilarityDoc[], dfCutoff: number): [number, number][] {
  const postings = new Map<string, number[]>();
  for (const doc of docs) {
    for (const token of new Set(doc.tokens)) {
      const list = postings.get(token);
      if (list === undefined) postings.set(token, [doc.id]);
      else list.push(doc.id);
    }
  }
  const maxDf = Math.max(1, Math.ceil(docs.length * dfCutoff));
  const seen = new Set<string>();
  const pairs: [number, number][] = [];
  for (const token of [...postings.keys()].sort()) {
    const ids = postings.get(token)!;
    if (ids.length > maxDf) continue;
    const sorted = [...ids].sort((x, y) => x - y);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const key = `${sorted[i]}:${sorted[j]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push([sorted[i]!, sorted[j]!]);
      }
    }
  }
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return pairs;
}

export function clusterDocs(
  docs: SimilarityDoc[],
  threshold: number,
  dfCutoff: number,
): number[][] {
  const sets = new Map<number, Set<string>>();
  for (const doc of docs) sets.set(doc.id, new Set(doc.tokens));

  const parent = new Map<number, number>();
  for (const doc of docs) parent.set(doc.id, doc.id);
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cursor = x;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor)!;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (x: number, y: number): void => {
    const rx = find(x);
    const ry = find(y);
    if (rx === ry) return;
    if (rx < ry) parent.set(ry, rx);
    else parent.set(rx, ry);
  };

  for (const [a, b] of candidatePairs(docs, dfCutoff)) {
    if (jaccard(sets.get(a)!, sets.get(b)!) >= threshold) union(a, b);
  }

  const groups = new Map<number, number[]>();
  for (const doc of docs) {
    const root = find(doc.id);
    const group = groups.get(root);
    if (group === undefined) groups.set(root, [doc.id]);
    else group.push(doc.id);
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => [...group].sort((x, y) => x - y))
    .sort((g, h) => g[0]! - h[0]!);
}
