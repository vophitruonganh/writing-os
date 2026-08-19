import { InputError } from "../errors.js";
// Absolute cap on how many documents a single token's postings list may
// span before candidatePairs skips it. The fractional dfCutoff alone does
// not bound the pass on large corpora: a token present in even a fixed
// fraction of documents still emits O(N^2) pairs as N grows, so this caps
// the worst case regardless of corpus size.
const ABSOLUTE_MAX_DF = 300;
export function jaccard(a, b) {
    if (a.size === 0 && b.size === 0)
        return 1;
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    let intersection = 0;
    for (const token of small)
        if (large.has(token))
            intersection++;
    const union = a.size + b.size - intersection;
    return union === 0 ? 0 : intersection / union;
}
function assertUnitFraction(value, name) {
    if (!Number.isFinite(value) || value <= 0 || value > 1) {
        throw new InputError(`${name} must be a finite number in (0, 1], got ${value}`);
    }
}
export function candidatePairs(docs, dfCutoff) {
    assertUnitFraction(dfCutoff, 'dfCutoff');
    const postings = new Map();
    for (const doc of docs) {
        for (const token of new Set(doc.tokens)) {
            const list = postings.get(token);
            if (list === undefined)
                postings.set(token, [doc.id]);
            else
                list.push(doc.id);
        }
    }
    const maxDf = Math.min(Math.max(1, Math.ceil(docs.length * dfCutoff)), ABSOLUTE_MAX_DF);
    const pairs = [];
    for (const token of [...postings.keys()].sort()) {
        const ids = postings.get(token);
        if (ids.length > maxDf)
            continue;
        const sorted = [...ids].sort((x, y) => x - y);
        for (let i = 0; i < sorted.length; i++) {
            for (let j = i + 1; j < sorted.length; j++) {
                pairs.push([sorted[i], sorted[j]]);
            }
        }
    }
    pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    // Postings for a given pair of ids can come from more than one token, so
    // dedupe by scanning the sorted array once instead of interning a
    // "id:id" string per pair (which retained one Set entry per pair and
    // dominated memory on large corpora).
    const deduped = [];
    for (let i = 0; i < pairs.length; i++) {
        const [a, b] = pairs[i];
        const prev = deduped[deduped.length - 1];
        if (prev !== undefined && prev[0] === a && prev[1] === b)
            continue;
        deduped.push([a, b]);
    }
    return deduped;
}
export function clusterDocs(docs, threshold, dfCutoff) {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
        throw new InputError(`threshold must be a finite number in [0, 1], got ${threshold}`);
    }
    const sets = new Map();
    for (const doc of docs)
        sets.set(doc.id, new Set(doc.tokens));
    const parent = new Map();
    for (const doc of docs)
        parent.set(doc.id, doc.id);
    const find = (x) => {
        let root = x;
        while (parent.get(root) !== root)
            root = parent.get(root);
        let cursor = x;
        while (parent.get(cursor) !== root) {
            const next = parent.get(cursor);
            parent.set(cursor, root);
            cursor = next;
        }
        return root;
    };
    const union = (x, y) => {
        const rx = find(x);
        const ry = find(y);
        if (rx === ry)
            return;
        if (rx < ry)
            parent.set(ry, rx);
        else
            parent.set(rx, ry);
    };
    for (const [a, b] of candidatePairs(docs, dfCutoff)) {
        if (jaccard(sets.get(a), sets.get(b)) >= threshold)
            union(a, b);
    }
    const groups = new Map();
    for (const doc of docs) {
        const root = find(doc.id);
        const group = groups.get(root);
        if (group === undefined)
            groups.set(root, [doc.id]);
        else
            group.push(doc.id);
    }
    return [...groups.values()]
        .filter((group) => group.length > 1)
        .map((group) => [...group].sort((x, y) => x - y))
        .sort((g, h) => g[0] - h[0]);
}
