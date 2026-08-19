import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { InputError } from "../errors.js";
import { parseJsonc } from "./jsonc.js";
const FORMATS = new Set(['flat-json', 'nested-json']);
export function loadBindings(path) {
    let raw;
    try {
        raw = readFileSync(path, 'utf8');
    }
    catch {
        throw new InputError(`cannot read bindings file: ${path}`);
    }
    const parsed = parseJsonc(raw, path);
    const product = parsed.product;
    if (typeof product !== 'string' || product.length === 0) {
        throw new InputError(`${path}: product must be a non-empty string`);
    }
    const locales = parsed.locales;
    if (!Array.isArray(locales) || locales.length === 0 || locales.some((l) => typeof l !== 'string')) {
        throw new InputError(`${path}: locales must be a non-empty array of strings`);
    }
    const sources = parsed.i18n;
    if (!Array.isArray(sources) || sources.length === 0) {
        throw new InputError(`${path}: i18n must be a non-empty array`);
    }
    const i18n = sources.map((entry, i) => {
        const item = entry;
        if (typeof item.path !== 'string' || item.path.length === 0) {
            throw new InputError(`${path}: i18n[${i}].path must be a non-empty string`);
        }
        if (typeof item.format !== 'string' || !FORMATS.has(item.format)) {
            throw new InputError(`${path}: i18n[${i}].format must be flat-json or nested-json`);
        }
        return { path: item.path, format: item.format };
    });
    return {
        product,
        locales: [...locales].sort(),
        i18n,
        componentMap: asStringRecord(parsed.componentMap, path, 'componentMap'),
        budgets: asNumberRecord(parsed.budgets, path, 'budgets'),
        glossary: asGlossarySection(parsed.glossary, path),
        lint: asLintSection(parsed.lint, path),
        content: asContentSection(parsed.content, path),
        placeholders: asPlaceholderSection(parsed.placeholders, path),
        soul: asOptionalPath(parsed.soul, path, 'soul'),
        toneMatrix: asOptionalPath(parsed.toneMatrix, path, 'toneMatrix'),
        evidenceRefPatterns: asStringArray(parsed.evidenceRefPatterns, path, 'evidenceRefPatterns'),
        keyNaming: asKeyNaming(parsed.keyNaming, path),
        ledger: asOptionalPath(parsed.ledger, path, 'ledger'),
        root: dirname(dirname(path)),
    };
}
// Shared by `soul` and `toneMatrix`: a path relative to `root`, or absent.
// Mirrors asContentSection's pack field -- same "undefined/null means not
// configured, anything else must be a real path" contract.
function asOptionalPath(value, path, field) {
    if (value === undefined || value === null)
        return null;
    if (typeof value !== 'string' || value.length === 0) {
        throw new InputError(`${path}: ${field} must be a non-empty string`);
    }
    return value;
}
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function asStringRecord(value, path, field) {
    if (value === undefined)
        return {};
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: ${field} must be an object`);
    }
    for (const [key, entry] of Object.entries(value)) {
        if (typeof entry !== 'string') {
            throw new InputError(`${path}: ${field}.${key} must be a string`);
        }
    }
    return value;
}
function asGlossarySection(value, path) {
    if (value === undefined)
        return { layers: [], componentTags: {} };
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: glossary must be an object`);
    }
    const layers = value.layers;
    const parsedLayers = [];
    if (layers !== undefined) {
        if (!Array.isArray(layers) || layers.some((l) => typeof l !== 'string' || l.length === 0)) {
            throw new InputError(`${path}: glossary.layers must be an array of non-empty strings`);
        }
        parsedLayers.push(...layers);
    }
    return { layers: parsedLayers, componentTags: asComponentTags(value.componentTags, path) };
}
function asComponentTags(value, path) {
    if (value === undefined)
        return {};
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: glossary.componentTags must be an object`);
    }
    const result = {};
    for (const [componentType, ids] of Object.entries(value)) {
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || id.length === 0)) {
            throw new InputError(`${path}: glossary.componentTags.${componentType} must be an array of non-empty strings`);
        }
        result[componentType] = [...ids];
    }
    return result;
}
const SEVERITIES = new Set(['error', 'warn', 'off']);
function asLintSection(value, path) {
    if (value === undefined)
        return { severity: {} };
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: lint must be an object`);
    }
    const severity = value.severity;
    if (severity === undefined)
        return { severity: {} };
    if (!isPlainObject(severity)) {
        throw new InputError(`${path}: lint.severity must be an object`);
    }
    for (const [ruleId, level] of Object.entries(severity)) {
        if (typeof level !== 'string' || !SEVERITIES.has(level)) {
            throw new InputError(`${path}: lint.severity.${ruleId} must be one of error, warn, off`);
        }
    }
    return { severity: severity };
}
function asPlaceholderSection(value, path) {
    if (value === undefined || value === null)
        return { optionalIn: {} };
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: placeholders must be an object`);
    }
    const raw = value.optionalIn;
    if (raw === undefined || raw === null)
        return { optionalIn: {} };
    if (!isPlainObject(raw)) {
        throw new InputError(`${path}: placeholders.optionalIn must be an object`);
    }
    const optionalIn = {};
    for (const locale of Object.keys(raw).sort()) {
        const names = raw[locale];
        if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || n.length === 0)) {
            throw new InputError(`${path}: placeholders.optionalIn.${locale} must be an array of non-empty placeholder names`);
        }
        optionalIn[locale] = [...names].sort();
    }
    return { optionalIn };
}
function asContentSection(value, path) {
    if (value === undefined)
        return { pack: null };
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: content must be an object`);
    }
    const pack = value.pack;
    if (pack === undefined || pack === null)
        return { pack: null };
    if (typeof pack !== 'string' || pack.length === 0) {
        throw new InputError(`${path}: content.pack must be a non-empty string`);
    }
    return { pack };
}
function asKeyNaming(value, path) {
    if (value === undefined || value === null)
        return null;
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: keyNaming must be an object`);
    }
    const pattern = value.pattern;
    if (typeof pattern !== 'string' || pattern.length === 0) {
        throw new InputError(`${path}: keyNaming.pattern must be a non-empty string`);
    }
    const slugMaxWords = value.slugMaxWords;
    if (typeof slugMaxWords !== 'number' || !Number.isInteger(slugMaxWords) || slugMaxWords <= 0) {
        throw new InputError(`${path}: keyNaming.slugMaxWords must be a positive integer`);
    }
    return { pattern, slugMaxWords };
}
function asStringArray(value, path, field) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.length === 0)) {
        throw new InputError(`${path}: ${field} must be an array of non-empty strings`);
    }
    return [...value];
}
function asNumberRecord(value, path, field) {
    if (value === undefined)
        return {};
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: ${field} must be an object`);
    }
    for (const [key, entry] of Object.entries(value)) {
        if (typeof entry !== 'number' || !Number.isFinite(entry)) {
            throw new InputError(`${path}: ${field}.${key} must be a number`);
        }
    }
    return value;
}
