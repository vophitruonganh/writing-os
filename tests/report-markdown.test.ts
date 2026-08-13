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
  lengthRatios: [{ key: 'w', ratio: 1.8, base: 'en', other: 'vi' }],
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
