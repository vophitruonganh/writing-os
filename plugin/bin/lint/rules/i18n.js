// i18n structural rules: mechanical checks over a key's presence, its
// placeholders, and its trailing shape across locales. None of these read
// the glossary or the content pack -- they only need the raw corpus that
// RuleContext.targets already carries.
import { placeholderNames } from "../../corpus/placeholder.js";
// A string ending mid-clause -- leading/trailing whitespace, or one of these
// characters -- is how runtime string concatenation gets built. Deliberately
// mechanical rather than clever: a heuristic that argues with writers about
// phrasing is not what this rule is for.
const TRAP_ENDING = /[,:;+-]$/;
// Separates key and locale in a composite map key, matching the convention
// src/index/report.ts already uses for the same (key, locale) pairing. A
// NUL byte can never appear in an authored i18n key or locale tag, unlike a
// plain space (`${key} ${locale}`), which a key containing a literal space
// could collide with.
const KEY_LOCALE_SEP = '\u0000';
function keyLocale(key, locale) {
    return `${key}${KEY_LOCALE_SEP}${locale}`;
}
function groupLocalesByKey(targets) {
    const byKey = new Map();
    for (const target of targets) {
        const locales = byKey.get(target.key);
        if (locales === undefined)
            byKey.set(target.key, new Set([target.locale]));
        else
            locales.add(target.locale);
    }
    return byKey;
}
function checkMissingLocale(ctx) {
    const byKey = groupLocalesByKey(ctx.targets);
    const findings = [];
    for (const key of [...byKey.keys()].sort()) {
        const present = [...byKey.get(key)].sort();
        for (const locale of ctx.bindings.locales) {
            if (present.includes(locale))
                continue;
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
function checkMissingVariable(ctx) {
    const textByKeyLocale = new Map();
    for (const target of ctx.targets) {
        // The i18n glob (`locales/{locale}/*.json`) legitimately matches several
        // files per locale, so two files defining the same key for the same
        // locale is possible corpus data, not just a hypothetical. Last-wins
        // here would silently drop whichever file readCorpus returned first;
        // checkDuplicateKey below is what surfaces that instead of leaving it
        // to this map to paper over.
        textByKeyLocale.set(keyLocale(target.key, target.locale), target.text);
    }
    const byKey = groupLocalesByKey(ctx.targets);
    const findings = [];
    for (const key of [...byKey.keys()].sort()) {
        const locales = byKey.get(key);
        for (const base of ctx.bindings.locales) {
            if (!locales.has(base))
                continue;
            const baseVars = placeholderNames(textByKeyLocale.get(keyLocale(key, base)));
            for (const other of ctx.bindings.locales) {
                if (other === base || !locales.has(other))
                    continue;
                const otherVars = placeholderNames(textByKeyLocale.get(keyLocale(key, other)));
                for (const variable of [...baseVars].sort()) {
                    // Presence, not arity: a placeholder repeated within one locale's
                    // text still collapses to one Set entry, so {count} used twice
                    // against the other locale's single {count} is not a parity
                    // violation -- only a placeholder missing outright is.
                    if (otherVars.has(variable))
                        continue;
                    // Some placeholders are grammatical markers rather than data, and
                    // whether a language needs one is a property of that language, not
                    // a mistake: English inflects with `{plural}`, Vietnamese does not
                    // mark number at all. A product declares those per locale in
                    // bindings, so the kernel never has to know which languages inflect.
                    // Config carries bare names; the finding carries the braced form.
                    if (isOptionalIn(ctx.bindings, other, variable))
                        continue;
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
function isOptionalIn(bindings, locale, variable) {
    const names = bindings.placeholders.optionalIn[locale];
    if (names === undefined)
        return false;
    return names.includes(variable.replace(/^\{|\}$/g, ''));
}
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// A key defined by more than one file for the same locale is ambiguous: the
// corpus does not say which file's text is authoritative, and every other
// rule in this file (checkMissingVariable above, checkMissingLocale) can
// only see one text per (key, locale) at a time. Surfacing the ambiguity
// itself, rather than resolving it silently, is what keeps a duplicated key
// from quietly swallowing whichever file readCorpus happened to read last.
function checkDuplicateKey(ctx) {
    const filesByKeyLocale = new Map();
    for (const target of ctx.targets) {
        const composite = keyLocale(target.key, target.locale);
        const files = filesByKeyLocale.get(composite);
        if (files === undefined)
            filesByKeyLocale.set(composite, [target.file]);
        else
            files.push(target.file);
    }
    const findings = [];
    for (const [composite, files] of filesByKeyLocale) {
        if (files.length < 2)
            continue;
        const [key, locale] = composite.split(KEY_LOCALE_SEP);
        const sortedFiles = [...files].sort(byCodeUnit);
        findings.push({
            rule: 'i18n/duplicate-key',
            message: `key defined in more than one file for locale ${locale}: ${sortedFiles.join(', ')}`,
            key,
            locale,
            data: { files: sortedFiles },
        });
    }
    return findings.sort((a, b) => byCodeUnit(a.key ?? '', b.key ?? '') || byCodeUnit(a.locale ?? '', b.locale ?? ''));
}
function checkConcatenationTrap(ctx) {
    const findings = [];
    for (const target of ctx.targets) {
        const hasEdgeWhitespace = /^\s/.test(target.text) || /\s$/.test(target.text);
        const hasTrapEnding = TRAP_ENDING.test(target.text);
        if (!hasEdgeWhitespace && !hasTrapEnding)
            continue;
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
export const missingLocaleRule = {
    id: 'i18n/missing-locale',
    defaultSeverity: 'error',
    check: checkMissingLocale,
};
export const missingVariableRule = {
    id: 'i18n/missing-variable',
    defaultSeverity: 'error',
    check: checkMissingVariable,
};
export const concatenationTrapRule = {
    id: 'i18n/concatenation-trap',
    defaultSeverity: 'warn',
    check: checkConcatenationTrap,
};
export const duplicateKeyRule = {
    id: 'i18n/duplicate-key',
    defaultSeverity: 'error',
    check: checkDuplicateKey,
};
