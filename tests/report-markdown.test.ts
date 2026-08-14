import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/index/markdown.ts';

const MODEL = {
  product: 'p',
  strings: 2,
  nearDuplicates: [
    {
      locale: 'en',
      variants: [
        { key: 'a', file: 'f.json', text: 'Sign out', occurrences: 3 },
        { key: 'b', file: 'f.json', text: 'Log out', occurrences: 1 },
      ],
      proposedCanonical: 'Sign out',
    },
  ],
  missingLocale: [{ key: 'x', presentIn: ['en'], missingIn: ['vi'] }],
  missingVariables: [{ key: 'y', variable: '{n}', presentIn: 'en', missingIn: 'vi' }],
  lengthOutliers: [
    { key: 'z', locale: 'en', componentType: 'button', charLen: 40, budget: 25 },
  ],
  oversizedClusters: [],
  exactDuplicates: [],
  lengthRatios: [{ key: 'w', ratio: 1.8, base: 'en', other: 'vi' }],
};

const MODEL_WITH_OVERSIZED = {
  ...MODEL,
  oversizedClusters: [
    {
      locale: 'vi',
      size: 41,
      distinctTexts: 37,
      keys: ['errors.a', 'errors.b'],
      sample: [
        { key: 'errors.a', text: 'Khong the ket noi' },
        { key: 'errors.b', text: 'Khong the ket noi may chu' },
      ],
    },
  ],
};

test('markdown contains a section per report dimension', () => {
  const md = renderMarkdown(MODEL);
  for (const heading of ['## ', 'Sign out', 'Log out', '| ']) {
    assert.ok(md.includes(heading), `missing ${heading}`);
  }
});

test('markdown marks the proposed canonical variant', () => {
  const md = renderMarkdown(MODEL);
  const canonicalLine = md.split('\n').find((l) => l.includes('Sign out') && l.includes('3'));
  assert.ok(canonicalLine?.includes('**'));
});

test('markdown is stable across calls', () => {
  assert.equal(renderMarkdown(MODEL), renderMarkdown(MODEL));
});

test('markdown reports no oversized clusters when there are none', () => {
  const section = renderMarkdown(MODEL)
    .split('## ')
    .find((s) => s.startsWith('Clusters too large'));
  assert.ok(section);
  assert.ok(section.includes('None found.'));
});

test('markdown renders an oversized cluster with its size and an escape hatch', () => {
  const md = renderMarkdown(MODEL_WITH_OVERSIZED);
  assert.ok(md.includes('| vi | 41 | 37 |'));
  assert.ok(md.includes('--threshold'));
});

test('markdown is stable across calls for oversized clusters too', () => {
  assert.equal(renderMarkdown(MODEL_WITH_OVERSIZED), renderMarkdown(MODEL_WITH_OVERSIZED));
});
