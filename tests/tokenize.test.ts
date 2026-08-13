import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenize, tokenSet } from "../src/corpus/tokenize.ts";

test("lowercases and splits on punctuation", () => {
  assert.deepEqual(tokenize("Sign out of your account?"), ["sign", "out", "of", "your", "account"]);
});

test("keeps Vietnamese diacritics intact", () => {
  assert.deepEqual(tokenize("Đăng xuất"), ["đăng", "xuất"]);
});

test("treats decomposed and precomposed Vietnamese as the same token", () => {
  const precomposed = tokenize("xuất");
  const decomposed = tokenize("xua\u0302\u0301t");
  assert.deepEqual(precomposed, decomposed);
});

test("preserves placeholders as single tokens", () => {
  assert.deepEqual(tokenize("You have {count} items"), ["you", "have", "items", "{count}"]);
});

test("keeps numbers as tokens", () => {
  assert.deepEqual(tokenize("retry in 30 seconds"), ["retry", "in", "30", "seconds"]);
});

test("returns an empty array for punctuation-only input", () => {
  assert.deepEqual(tokenize("!!! ..."), []);
});

test("tokenSet deduplicates", () => {
  assert.deepEqual([...tokenSet("go go go")], ["go"]);
});
