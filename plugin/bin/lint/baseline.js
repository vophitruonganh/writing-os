// Baseline ratchet (spec §4.6). A baseline lets a dirty corpus adopt the gate
// incrementally: `wos lint --baseline <f>` reports only violations that are
// *not* in the baseline. Keying on a hash of the violating text, not just its
// location, is what stops a baseline from becoming a blanket amnesty -- edit
// the string and its entry no longer matches, so the finding is new again.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { InputError } from "../errors.js";
const BASELINE_VERSION = 1;
export function loadBaseline(path) {
    let raw;
    try {
        raw = readFileSync(path, 'utf8');
    }
    catch {
        throw new InputError(`cannot read baseline file: ${path}`);
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new InputError(`cannot parse baseline file ${path}: ${detail}`);
    }
    return validateBaseline(parsed, path);
}
const KNOWN_TOP_FIELDS = new Set(['version', 'entries']);
const KNOWN_ENTRY_FIELDS = new Set(['rule', 'file', 'key', 'textHash']);
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validateBaseline(value, path) {
    if (!isPlainObject(value)) {
        throw new InputError(`${path}: baseline must be an object`);
    }
    for (const field of Object.keys(value)) {
        if (!KNOWN_TOP_FIELDS.has(field)) {
            throw new InputError(`${path}: unrecognised field "${field}"`);
        }
    }
    // Unsupported, not merely "wrong type" -- a version mismatch means a
    // future baseline format landed and this reader must refuse to guess at
    // it, rather than silently misreading fields that happen to still parse.
    if (value.version !== BASELINE_VERSION) {
        throw new InputError(`${path}: unsupported baseline version: ${JSON.stringify(value.version)}`);
    }
    if (!Array.isArray(value.entries)) {
        throw new InputError(`${path}: entries must be an array`);
    }
    const entries = value.entries.map((entry, i) => validateEntry(entry, path, i));
    return { version: BASELINE_VERSION, entries };
}
function validateEntry(entry, path, index) {
    if (!isPlainObject(entry)) {
        throw new InputError(`${path}: entries[${index}] must be an object`);
    }
    for (const field of Object.keys(entry)) {
        if (!KNOWN_ENTRY_FIELDS.has(field)) {
            throw new InputError(`${path}: entries[${index}] has unrecognised field "${field}"`);
        }
    }
    return {
        rule: requireEntryString(entry, 'rule', path, index),
        // file and key may legitimately be empty strings -- see deriveEntry's
        // comment on the two structural i18n rules that report no file.
        file: requireEntryString(entry, 'file', path, index),
        key: requireEntryString(entry, 'key', path, index),
        textHash: requireEntryString(entry, 'textHash', path, index),
    };
}
function requireEntryString(entry, field, path, index) {
    const value = entry[field];
    if (typeof value !== 'string') {
        throw new InputError(`${path}: entries[${index}].${field} must be a string`);
    }
    return value;
}
function hashText(text) {
    return createHash('sha256').update(text.normalize('NFC')).digest('hex');
}
function findMatchingTarget(finding, targets) {
    if (finding.file === undefined)
        return undefined;
    return targets.find((target) => target.file === finding.file &&
        target.key === (finding.key ?? '') &&
        (finding.locale === undefined || target.locale === finding.locale));
}
// A finding's identity for baseline purposes: which rule fired, where, and a
// hash of the text that triggered it. `i18n/missing-locale` and
// `i18n/missing-variable` report a location with no backing target -- the
// violation *is* the text's absence, so there is no text to hash -- and both
// hash the empty string instead. That is safe rather than a hole: once such
// a violation is fixed the rule stops firing outright, it does not go on
// firing with different text, so there is no "changed text" case an
// empty-string hash could fail to catch.
function deriveEntry(finding, targets) {
    const target = findMatchingTarget(finding, targets);
    return {
        rule: finding.rule,
        file: finding.file ?? '',
        key: finding.key ?? '',
        textHash: hashText(target?.text ?? ''),
    };
}
function entryIdentity(entry) {
    return [entry.rule, entry.file, entry.key, entry.textHash].join(' ');
}
// Findings not present in the baseline pass through unchanged; the baseline
// itself never touches severity, so a survivor keeps whatever severity the
// engine already stamped on it.
export function applyBaseline(findings, baseline, targets) {
    const known = new Set(baseline.entries.map(entryIdentity));
    return findings.filter((finding) => !known.has(entryIdentity(deriveEntry(finding, targets))));
}
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// (rule, file, key, textHash) -- deterministic regardless of the order
// findings arrived in, so `writeBaseline` twice over the same input is
// byte-identical (spec's "index report run twice must be byte-identical"
// invariant, applied here to the baseline file).
function compareEntries(a, b) {
    return (byCodeUnit(a.rule, b.rule) ||
        byCodeUnit(a.file, b.file) ||
        byCodeUnit(a.key, b.key) ||
        byCodeUnit(a.textHash, b.textHash));
}
// Captures every finding handed to it as a baseline entry, unconditionally
// -- severity is irrelevant here. A brownfield rollout baselines the whole
// dirty corpus (errors and warnings both) so the gate goes green on day one;
// which severities still print after that is `wos lint`'s job, not the
// baseline's.
export function writeBaseline(findings, targets, path) {
    const entries = findings.map((finding) => deriveEntry(finding, targets)).sort(compareEntries);
    const baseline = { version: BASELINE_VERSION, entries };
    writeFileSync(path, JSON.stringify(baseline, null, 2) + '\n');
    return baseline;
}
// The sentinel hash deriveEntry stamps on the two structural i18n rules that
// have no backing target (see deriveEntry's comment) -- computed once so
// isEntryLive can recognise those entries without re-hashing the empty
// string on every call.
const EMPTY_TEXT_HASH = hashText('');
// Spec §4.6 defines a baseline entry as stale when "string bị xoá hoặc sửa"
// (the string was deleted or edited) -- nothing about whether a rule
// currently fires for it. `findings`-based staleness conflated the two: a
// severity turned to `off`, or a budget loosened, makes the rule stop
// firing for a string that never changed, which is not what the spec calls
// stale (Phase E-F review findings 2/3 -- both reproduced a config change
// alone pruning entries whose corpus text was untouched). So this checks
// each entry against `targets` -- the corpus itself -- directly: an entry
// is live iff some target still carries the exact file/key/text the entry's
// hash was computed from. The two structural rules
// (`i18n/missing-locale`, `i18n/missing-variable`) are the one carve-out:
// deriveEntry's comment explains they have no backing target at all, so
// their entries (tagged by the empty-string sentinel hash) fall back to the
// findings-based check that was this module's only definition before --
// "does some finding still report this identity right now" is the only
// signal available for a violation that is itself an absence.
function isEntryLive(entry, liveFindings, targets) {
    if (entry.textHash === EMPTY_TEXT_HASH) {
        return liveFindings.has(entryIdentity(entry));
    }
    return targets.some((target) => target.file === entry.file && target.key === entry.key && hashText(target.text) === entry.textHash);
}
// The set of entry identities today's findings would produce -- the only
// input isEntryLive needs for the structural-rule carve-out above.
function liveFindingIdentities(findings, targets) {
    return new Set(findings.map((finding) => entryIdentity(deriveEntry(finding, targets))));
}
// `wos baseline status` (spec §4.6): a ratchet that only ever grows is
// amnesty, not a ratchet, so this reports how much of the current baseline
// is slack that could be dropped for free -- entries no live target
// matches any more. Purely informational: it never mutates the baseline
// file, and it never fails on findings the way `wos lint` does.
export function baselineStatus(baseline, findings, targets) {
    const liveFindings = liveFindingIdentities(findings, targets);
    const byRule = new Map();
    let stale = 0;
    for (const entry of baseline.entries) {
        const rec = byRule.get(entry.rule) ?? { rule: entry.rule, entries: 0, stale: 0 };
        rec.entries++;
        if (!isEntryLive(entry, liveFindings, targets)) {
            rec.stale++;
            stale++;
        }
        byRule.set(entry.rule, rec);
    }
    const rules = [...byRule.keys()].sort(byCodeUnit);
    return {
        entries: baseline.entries.length,
        stale,
        byRule: rules.map((rule) => byRule.get(rule)),
    };
}
// `wos baseline write --prune`: rewrites the baseline with exactly its
// stale entries dropped. Filters the *existing* entries against the corpus
// rather than regenerating from today's findings -- prune only ever shrinks
// a baseline. Regenerating would silently fold in a violation the baseline
// has never seen, which is what plain `wos baseline write` is for, not
// this one.
export function pruneBaseline(baseline, findings, targets, path) {
    const liveFindings = liveFindingIdentities(findings, targets);
    const entries = baseline.entries.filter((entry) => isEntryLive(entry, liveFindings, targets));
    const prunedCount = baseline.entries.length - entries.length;
    const pruned = { version: BASELINE_VERSION, entries };
    writeFileSync(path, JSON.stringify(pruned, null, 2) + '\n');
    return { baseline: pruned, prunedCount };
}
