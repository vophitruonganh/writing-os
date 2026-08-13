import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jaccard, candidatePairs, clusterDocs } from '../src/index/similarity.ts';

test('jaccard of identical sets is 1', () => {
  assert.equal(jaccard(new Set(['a', 'b']), new Set(['a', 'b'])), 1);
});

test('jaccard of disjoint sets is 0', () => {
  assert.equal(jaccard(new Set(['a']), new Set(['b'])), 0);
});

test('jaccard of two empty sets is 1', () => {
  assert.equal(jaccard(new Set(), new Set()), 1);
});

test('jaccard is symmetric and correct for a partial overlap', () => {
  const a = new Set(['a', 'b', 'c']);
  const b = new Set(['b', 'c', 'd']);
  assert.equal(jaccard(a, b), 0.5);
  assert.equal(jaccard(b, a), 0.5);
});

test('candidatePairs skips tokens above the document-frequency cutoff', () => {
  const docs = [
    { id: 1, tokens: ['the', 'cat'] },
    { id: 2, tokens: ['the', 'dog'] },
    { id: 3, tokens: ['the', 'cat'] },
  ];
  const pairs = candidatePairs(docs, 0.6);
  assert.deepEqual(pairs, [[1, 3]]);
});

test('candidatePairs returns each pair once, low id first', () => {
  const docs = [
    { id: 7, tokens: ['x', 'y'] },
    { id: 3, tokens: ['x', 'y'] },
  ];
  assert.deepEqual(candidatePairs(docs, 1), [[3, 7]]);
});

test('clusterDocs groups transitively and sorts deterministically', () => {
  const docs = [
    { id: 1, tokens: ['payment', 'gateway', 'timed', 'out'] },
    { id: 2, tokens: ['payment', 'gateway', 'timed', 'out', 'again'] },
    { id: 3, tokens: ['welcome', 'aboard'] },
  ];
  assert.deepEqual(clusterDocs(docs, 0.6, 1), [[1, 2]]);
});

test('clusterDocs returns no clusters when nothing meets the threshold', () => {
  const docs = [
    { id: 1, tokens: ['a', 'b'] },
    { id: 2, tokens: ['c', 'd'] },
  ];
  assert.deepEqual(clusterDocs(docs, 0.6, 1), []);
});

test('candidatePairs rejects a non-finite dfCutoff instead of silently disabling the cutoff', () => {
  const docs = [
    { id: 1, tokens: ['a'] },
    { id: 2, tokens: ['a'] },
  ];
  assert.throws(() => candidatePairs(docs, NaN), /dfCutoff/);
});

test('candidatePairs rejects a dfCutoff outside (0, 1]', () => {
  const docs = [{ id: 1, tokens: ['a'] }];
  assert.throws(() => candidatePairs(docs, 0), /dfCutoff/);
  assert.throws(() => candidatePairs(docs, -1), /dfCutoff/);
  assert.throws(() => candidatePairs(docs, 1.5), /dfCutoff/);
});

test('clusterDocs rejects a threshold outside [0, 1]', () => {
  const docs = [
    { id: 1, tokens: ['a'] },
    { id: 2, tokens: ['a'] },
  ];
  assert.throws(() => clusterDocs(docs, -0.1, 1), /threshold/);
  assert.throws(() => clusterDocs(docs, 1.1, 1), /threshold/);
  assert.throws(() => clusterDocs(docs, NaN, 1), /threshold/);
});

test('candidatePairs caps document frequency at an absolute ceiling regardless of corpus size', () => {
  // A token present in every document stays over any dfCutoff-derived
  // maxDf once the corpus is large enough, so this asserts the pass does
  // not degrade into emitting O(N^2) pairs for a token that common.
  const n = 700;
  const docs = Array.from({ length: n }, (_, i) => ({ id: i + 1, tokens: ['common'] }));
  assert.deepEqual(candidatePairs(docs, 1), []);
});
