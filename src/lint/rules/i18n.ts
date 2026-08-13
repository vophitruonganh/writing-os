// i18n structural rules: mechanical checks over a key's presence, its
// placeholders, and its trailing shape across locales. None of these read
// the glossary or the content pack -- they only need the raw corpus that
// RuleContext.targets already carries.
import { PLACEHOLDER } from '../../corpus/placeholder.ts';
import type { LintTarget, Rule, RuleContext, RuleFinding } from '../types.ts';

// A string ending mid-clause -- leading/trailing whitespace, or one of these
// characters -- is how runtime string concatenation gets built. Deliberately
// mechanical rather than clever: a heuristic that argues with writers about
// phrasing is not what this rule is for.
const TRAP_ENDING = /[,:;+-]$/;

function groupLocalesByKey(targets: LintTarget[]): Map<string, Set<string>> {
  const byKey = new Map<string, Set<string>>();
  for (const target of targets) {
    const locales = byKey.get(target.key);
    if (locales === undefined) byKey.set(target.key, new Set([target.locale]));
    else locales.add(target.locale);
  }
  return byKey;
}

function checkMissingLocale(ctx: RuleContext): RuleFinding[] {
  const byKey = groupLocalesByKey(ctx.targets);
  const findings: RuleFinding[] = [];
  for (const key of [...byKey.keys()].sort()) {
    const present = [...byKey.get(key)!].sort();
    for (const locale of ctx.bindings.locales) {
      if (present.includes(locale)) continue;
      findings.push({
        rule: 'i18n/missing-locale',
        message: `key present in ${present.join(', ')} but missing in ${locale}`,
        key,
        locale,
        data: { presentIn: present, missingIn: locale },
      });
    }
  }
  return findings;
}

function checkMissingVariable(ctx: RuleContext): RuleFinding[] {
  const textByKeyLocale = new Map<string, string>();
  for (const target of ctx.targets) {
    textByKeyLocale.set(`${target.key} ${target.locale}`, target.text);
  }
  const byKey = groupLocalesByKey(ctx.targets);
  const findings: RuleFinding[] = [];
  for (const key of [...byKey.keys()].sort()) {
    const locales = byKey.get(key)!;
    for (const base of ctx.bindings.locales) {
      if (!locales.has(base)) continue;
      const baseVars = new Set(textByKeyLocale.get(`${key} ${base}`)!.match(PLACEHOLDER) ?? []);
      for (const other of ctx.bindings.locales) {
        if (other === base || !locales.has(other)) continue;
        const otherVars = new Set(
          textByKeyLocale.get(`${key} ${other}`)!.match(PLACEHOLDER) ?? [],
        );
        for (const variable of [...baseVars].sort()) {
          // Presence, not arity: a placeholder repeated within one locale's
          // text still collapses to one Set entry, so {count} used twice
          // against the other locale's single {count} is not a parity
          // violation -- only a placeholder missing outright is.
          if (otherVars.has(variable)) continue;
          findings.push({
            rule: 'i18n/missing-variable',
            message: `placeholder ${variable} present in ${base} but missing in ${other}`,
            key,
            locale: other,
            data: { variable, presentIn: base, missingIn: other },
          });
        }
      }
    }
  }
  return findings;
}

function checkConcatenationTrap(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    const hasEdgeWhitespace = /^\s/.test(target.text) || /\s$/.test(target.text);
    const hasTrapEnding = TRAP_ENDING.test(target.text);
    if (!hasEdgeWhitespace && !hasTrapEnding) continue;
    findings.push({
      rule: 'i18n/concatenation-trap',
      message: hasEdgeWhitespace
        ? 'text has leading or trailing whitespace'
        : 'text ends with a character that suggests runtime concatenation',
      file: target.file,
      key: target.key,
      locale: target.locale,
    });
  }
  return findings;
}

export const missingLocaleRule: Rule = {
  id: 'i18n/missing-locale',
  defaultSeverity: 'error',
  check: checkMissingLocale,
};

export const missingVariableRule: Rule = {
  id: 'i18n/missing-variable',
  defaultSeverity: 'error',
  check: checkMissingVariable,
};

export const concatenationTrapRule: Rule = {
  id: 'i18n/concatenation-trap',
  defaultSeverity: 'warn',
  check: checkConcatenationTrap,
};
