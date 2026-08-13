// English prose-judgement rules: sentence-case and terminal punctuation on
// button-like copy. Both default to `warn` (spec invariant 8) -- unlike the
// structural rules in i18n.ts and length.ts, these judge phrasing rather
// than a fact about the corpus, and a judgement rule earns `error` only
// after false positives are measured against a real corpus (deferred, see
// the Phase B plan's "Deferred, with reason" for style/vi/no-word-by-word,
// the sibling rule that needs exactly that calibration).
//
// "Button-like" is `ctx.content.styleGroups.buttonLike`, a data-pack field
// (knowledge/factory/content.jsonc), never a hardcoded component-type list
// here -- the domain-leak gate is not what stops that hardcoding, since
// component-type ids are ASCII technical strings, but a product's own set of
// button-like components is still product configuration, not kernel logic.
import { stripPlaceholders } from '../../corpus/placeholder.ts';
import type { ContentPack, Rule, RuleContext, RuleFinding } from '../types.ts';

// Case-preserving word extraction, matching the word shape term.ts already
// uses for the same reason: judging casing needs the exact on-page letters,
// which tokenize() (src/corpus/tokenize.ts) throws away by lowercasing.
const WORD = /\p{L}[\p{L}\p{M}\p{N}]*|\p{N}+/gu;

function words(text: string): string[] {
  // Placeholders are not prose -- `{count}` is a variable name a writer does
  // not control the casing of, so it must never be judged as a capitalised
  // word. This strips whole ICU constructs too (`{count, plural, one
  // {Delete item} other {Delete items}}`): the wording inside an ICU
  // sub-pattern is placeholder content, not copy the writer controls the
  // casing of either.
  return stripPlaceholders(text).match(WORD) ?? [];
}

// A word starting with an uppercase letter is only a sentence-case violation
// if it also contains a lowercase letter. An acronym like "PDF" has no
// lowercase letter and is exempt -- this is what lets "Export to PDF" pass
// while "Save Changes" fires.
function isTitleCaseWord(word: string): boolean {
  return /^\p{Lu}/u.test(word) && /\p{Ll}/u.test(word);
}

function isButtonLike(content: ContentPack, componentType: string | null): boolean {
  if (componentType === null) return false;
  return (content.styleGroups.buttonLike ?? []).includes(componentType);
}

// Compares the primary language subtag only (BCP 47's first `-`/`_`-delimited
// segment), not the full locale tag: a bindings file scoping locales as
// `en-US`/`vi-VN` must still trip both rules on the English side, not lose
// them outright because `"en-US" !== "en"` never matches. `isEnglish`
// intentionally has no equivalent narrowing for non-`en` locales -- both
// rules in this file are EN-specific by design, and style/vi/* is a
// deliberately separate, deferred rule family (Phase B plan) rather than one
// heuristic trying to serve both locales.
function isEnglish(locale: string): boolean {
  return locale.split(/[-_]/)[0]!.toLowerCase() === 'en';
}

function checkSentenceCaseButton(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    if (!isEnglish(target.locale)) continue;
    if (!isButtonLike(ctx.content, target.componentType)) continue;
    const ws = words(target.text);
    const offender = ws.slice(1).find(isTitleCaseWord);
    if (offender === undefined) continue;
    findings.push({
      rule: 'style/en/sentence-case-button',
      message: `button-like text is not sentence case: "${offender}" is capitalised`,
      file: target.file,
      key: target.key,
      locale: target.locale,
      data: { componentType: target.componentType, word: offender },
    });
  }
  return findings;
}

function checkPunctuationButton(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    if (!isEnglish(target.locale)) continue;
    if (!isButtonLike(ctx.content, target.componentType)) continue;
    if (!target.text.endsWith('.')) continue;
    findings.push({
      rule: 'style/en/punctuation-button',
      message: 'button-like text ends with a period',
      file: target.file,
      key: target.key,
      locale: target.locale,
      data: { componentType: target.componentType },
    });
  }
  return findings;
}

export const sentenceCaseButtonRule: Rule = {
  id: 'style/en/sentence-case-button',
  defaultSeverity: 'warn',
  check: checkSentenceCaseButton,
};

export const punctuationButtonRule: Rule = {
  id: 'style/en/punctuation-button',
  defaultSeverity: 'warn',
  check: checkPunctuationButton,
};
