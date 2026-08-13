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

test("keeps a hyphenated placeholder name intact instead of shredding it into words", () => {
  assert.deepEqual(tokenize("hi {user-name}"), ["hi", "{user-name}"]);
});

test("extracts the variable name from an ICU plural placeholder", () => {
  assert.deepEqual(tokenize("{count, plural, one {# item}}"), ["{count}"]);
});

test("distinguishes placeholders that differ only by case", () => {
  assert.notDeepEqual(tokenize("{Count}"), tokenize("{count}"));
  assert.deepEqual(tokenize("{Count}"), ["{Count}"]);
  assert.deepEqual(tokenize("{count}"), ["{count}"]);
});
