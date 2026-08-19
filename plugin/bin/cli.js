import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError } from "./errors.js";
import { emit, makeEnvelope } from "./envelope.js";
import { loadBindings } from "./config/bindings.js";
import { buildIndex } from "./index/build.js";
import { buildMergedIndex } from "./index/merge.js";
import { queryTerm, querySimilar } from "./index/query.js";
import { buildReport, DEFAULT_MAX_CLUSTER_SIZE } from "./index/report.js";
import { renderMarkdown } from "./index/markdown.js";
import { compileGlossary } from "./glossary/compile.js";
import { crossProductDriftRule } from "./lint/rules/term-cross.js";
import { runLint, runLintForRun } from "./lint/run.js";
import { baselineStatus, loadBaseline, pruneBaseline, writeBaseline } from "./lint/baseline.js";
import { buildContextPacket } from "./context/packet.js";
import { validateBrief } from "./delivery/brief.js";
import { validateContract } from "./delivery/contract.js";
import { runStart, runStatus } from "./delivery/run.js";
import { submitCandidates, submitCurator } from "./delivery/submit.js";
import { checkBudget } from "./delivery/budget.js";
import { validateDelivery } from "./delivery/verdict.js";
import { checkKey } from "./delivery/keys.js";
import { runServer } from "./mcp/server.js";
export function parseArgs(argv) {
    const positionals = [];
    const flags = {};
    const repeatedFlags = {};
    const pushRepeated = (name, value) => {
        (repeatedFlags[name] ??= []).push(value);
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!arg.startsWith('-')) {
            positionals.push(arg);
            continue;
        }
        if (!arg.startsWith('--')) {
            throw new InputError(`unsupported short flag: ${arg}`);
        }
        const body = arg.slice(2);
        const eq = body.indexOf('=');
        if (eq >= 0) {
            const name = body.slice(0, eq);
            const value = body.slice(eq + 1);
            flags[name] = value;
            pushRepeated(name, value);
            continue;
        }
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
            flags[body] = next;
            pushRepeated(body, next);
            i++;
        }
        else {
            flags[body] = true;
        }
    }
    return { positionals, flags, repeatedFlags };
}
export function requireString(flags, name) {
    const value = flags[name];
    if (typeof value !== 'string' || value.length === 0) {
        throw new InputError(`missing required flag: --${name}`);
    }
    return value;
}
// Sibling of requireString for flags a command accepts more than once. Reads
// from `repeatedFlags`, not `flags`, so a single occurrence and N
// occurrences both resolve the same way (`flags` would silently drop every
// occurrence but the last).
export function requireStrings(repeatedFlags, name) {
    const values = repeatedFlags[name];
    if (values === undefined || values.length === 0) {
        throw new InputError(`missing required flag: --${name}`);
    }
    return values;
}
// Every `--out` names a file the caller wants written, and the directory
// holding it is an implementation detail of that path, not a separate thing
// the caller is asking for. Without this, both plugin commands failed on
// their very first run against any product: `/copy-learn` and `/copy-audit`
// build into `.wos/copy-<name>/index.db`, whose parent has never existed yet.
function ensureParentDir(outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
}
export async function main(argv) {
    try {
        const { positionals, flags, repeatedFlags } = parseArgs(argv);
        const command = positionals.join(' ');
        if (command === '' || flags.help === true) {
            emit(makeEnvelope('help', [], {
                commands: [
                    'index build',
                    'index query',
                    'index report',
                    'glossary compile',
                    'lint',
                    'baseline write',
                    'baseline status',
                    'context',
                    'brief validate',
                    'contract validate',
                    'run start',
                    'run status',
                    'run submit',
                    'budget check',
                    'delivery validate',
                    'key check',
                    'mcp serve',
                ],
            }));
            return 0;
        }
        if (command === 'index build') {
            // A single `--bindings` keeps buildIndex's existing, separately-tested
            // path untouched; two or more switch to the merged builder (spec
            // §7.2) so the `product` column strings already carried can span
            // several products in one SQLite file, deterministically in
            // --bindings order.
            const bindingsPaths = requireStrings(repeatedFlags, 'bindings');
            const dbPath = requireString(flags, 'out');
            ensureParentDir(dbPath);
            const envelope = bindingsPaths.length === 1
                ? buildIndex({ bindingsPath: bindingsPaths[0], dbPath })
                : buildMergedIndex({ bindingsPaths, dbPath });
            emit(envelope);
            return 0;
        }
        if (command === 'index query') {
            const dbPath = requireString(flags, 'db');
            if (typeof flags.similar === 'string') {
                const threshold = typeof flags.threshold === 'string' ? Number(flags.threshold) : 0.6;
                if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
                    throw new InputError('--threshold must be a number in (0, 1]');
                }
                emit(querySimilar(dbPath, flags.similar, threshold));
                return 0;
            }
            emit(queryTerm(dbPath, requireString(flags, 'term')));
            return 0;
        }
        if (command === 'index report') {
            const threshold = typeof flags.threshold === 'string' ? Number(flags.threshold) : 0.6;
            const dfCutoff = typeof flags['df-cutoff'] === 'string' ? Number(flags['df-cutoff']) : 0.2;
            if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
                throw new InputError('--threshold must be a number in (0, 1]');
            }
            if (!Number.isFinite(dfCutoff) || dfCutoff <= 0 || dfCutoff > 1) {
                throw new InputError('--df-cutoff must be a number in (0, 1]');
            }
            const maxClusterSize = typeof flags['max-cluster-size'] === 'string'
                ? Number(flags['max-cluster-size'])
                : DEFAULT_MAX_CLUSTER_SIZE;
            if (!Number.isInteger(maxClusterSize) || maxClusterSize < 1) {
                throw new InputError('--max-cluster-size must be an integer >= 1');
            }
            const { envelope, model } = buildReport(requireString(flags, 'db'), requireString(flags, 'bindings'), threshold, dfCutoff, maxClusterSize);
            if (flags.format === 'md') {
                process.stdout.write(renderMarkdown(model));
                return 0;
            }
            emit(envelope);
            return 0;
        }
        if (command === 'glossary compile') {
            const bindingsPaths = requireStrings(repeatedFlags, 'bindings');
            if (bindingsPaths.length === 1) {
                const bindings = loadBindings(bindingsPaths[0]);
                const glossary = compileGlossary(bindings);
                if (typeof flags.out === 'string') {
                    ensureParentDir(flags.out);
                    writeFileSync(flags.out, JSON.stringify(glossary, null, 2) + '\n');
                    emit(makeEnvelope('glossary compile', [], {
                        product: bindings.product,
                        hash: glossary.hash,
                        terms: glossary.terms.length,
                        out: flags.out,
                    }));
                    return 0;
                }
                emit(makeEnvelope('glossary compile', [], {
                    product: bindings.product,
                    glossary,
                }));
                return 0;
            }
            // Two or more --bindings: each product's own glossary is still a
            // single-bindings call away, so this branch reports only what
            // repeating --bindings buys -- term/cross-product-drift (spec §4.3),
            // config-tunable via the first (primary) product's bindings.lint
            // .severity, the same "first bindings governs anything singular"
            // convention `index build`'s merged meta uses for products order.
            if (typeof flags.out === 'string') {
                throw new InputError('--out is not supported with multiple --bindings: ambiguous which product\'s glossary to write');
            }
            const compiled = bindingsPaths.map((path) => {
                const bindings = loadBindings(path);
                return { bindings, glossary: compileGlossary(bindings) };
            });
            const primary = compiled[0].bindings;
            const severity = primary.lint.severity[crossProductDriftRule.id] ?? crossProductDriftRule.defaultSeverity;
            const findings = severity === 'off'
                ? []
                : crossProductDriftRule
                    .check(compiled.map(({ bindings, glossary }) => ({ product: bindings.product, glossary })))
                    .map((finding) => ({ ...finding, severity }));
            emit(makeEnvelope('glossary compile', findings, {
                products: compiled.map((c) => c.bindings.product),
            }));
            // Informational like `wos index *`: cross-product drift is something a
            // human ratifies across products, not a build gate -- spec §4.1
            // reserves exit 1 for `lint` and `* validate`.
            return 0;
        }
        if (command === 'lint') {
            const bindingsPath = requireString(flags, 'bindings');
            // `--run` switches the engine from corpus-mode to run-mode: findings
            // come from a run's submitted candidates instead of the i18n corpus,
            // and the report is written into the run directory through
            // writeOwned rather than only printed -- this is the repair loop's
            // evidence, per spec §4.5, not a one-off report.
            if (flags.run !== undefined) {
                const runId = requireString(flags, 'run');
                const briefPath = requireString(flags, 'brief');
                const { envelope, errorCount } = runLintForRun({ runId, bindingsPath, briefPath });
                emit(envelope);
                return errorCount > 0 ? 1 : 0;
            }
            const baselinePath = flags.baseline === undefined ? undefined : requireString(flags, 'baseline');
            // `--file` filters the report to one file's findings without narrowing
            // the corpus the linters actually run over -- see runLint's
            // filterByFile for why that distinction matters for cross-record
            // rules. It is what the PostToolUse hook (Phase C task 5) uses to show
            // a developer only the file they just edited.
            const filePath = flags.file === undefined ? undefined : requireString(flags, 'file');
            const { envelope, errorCount } = runLint({ bindingsPath, baselinePath, filePath });
            emit(envelope);
            // The first kernel command that can gate a build: an `error`-severity
            // finding surviving the baseline exits 1, distinct from the `2`
            // reserved for invalid input. `wos index *` above is purely
            // informational and never does this -- this is the line where `wos`
            // stops being a reporting tool.
            return errorCount > 0 ? 1 : 0;
        }
        if (command === 'baseline write') {
            const bindingsPath = requireString(flags, 'bindings');
            const outPath = requireString(flags, 'out');
            ensureParentDir(outPath);
            if (flags.prune !== undefined && flags.prune !== true) {
                throw new InputError('--prune takes no value');
            }
            // `--prune` is a distinct mode, not a modifier on the full write below:
            // it rewrites an *existing* baseline (spec §4.6's ratchet), dropping
            // only the entries that no longer match a live finding, so a prune
            // never folds in a violation the baseline has never seen the way a
            // full write would.
            if (flags.prune === true) {
                const baselinePath = requireString(flags, 'baseline');
                const existing = loadBaseline(baselinePath);
                const { envelope, targets } = runLint({ bindingsPath });
                const { baseline, prunedCount } = pruneBaseline(existing, envelope.findings, targets, outPath);
                emit(makeEnvelope('baseline write', [], {
                    out: outPath,
                    entries: baseline.entries.length,
                    pruned: prunedCount,
                }));
                return 0;
            }
            // No --baseline here: a baseline is written from the corpus's current,
            // unfiltered findings -- baselining against an existing baseline would
            // only ever narrow it, never let a ratchet start over.
            const { envelope, targets } = runLint({ bindingsPath });
            const baseline = writeBaseline(envelope.findings, targets, outPath);
            emit(makeEnvelope('baseline write', [], {
                out: outPath,
                entries: baseline.entries.length,
            }));
            return 0;
        }
        if (command === 'baseline status') {
            const bindingsPath = requireString(flags, 'bindings');
            const baselinePath = requireString(flags, 'baseline');
            // loadBaseline raises InputError (exit 2) naming the path when it is
            // missing or malformed -- status is informational about baseline
            // *content*, never about a bad invocation, so that stays a hard
            // failure rather than an empty report.
            const baseline = loadBaseline(baselinePath);
            const { envelope, targets } = runLint({ bindingsPath });
            const status = baselineStatus(baseline, envelope.findings, targets);
            emit(makeEnvelope('baseline status', [], {
                baseline: baselinePath,
                ...status,
            }));
            // Informational like `wos index *` and `wos run status`: staleness is
            // data for a human to act on with `--prune`, never a gate on its own.
            return 0;
        }
        if (command === 'context') {
            const bindingsPath = requireString(flags, 'bindings');
            // Mirrors `lint --file`'s requireString pattern: `--component-type`
            // (or `--surface`) as the last token on the line, or immediately
            // followed by another `--flag`, parses to boolean `true`, not a
            // missing value. Accepting that silently would resolve to `undefined`
            // scope -- indistinguishable from a correctly-scoped packet for a
            // component with no vocabulary yet -- for what is actually a mistyped
            // invocation.
            const componentType = flags['component-type'] === undefined ? undefined : requireString(flags, 'component-type');
            const surface = flags.surface === undefined ? undefined : requireString(flags, 'surface');
            // `--all` takes no value; `--all=true` / `--all true` must not
            // silently degrade to a scoped (here: empty) packet by comparing
            // the resulting string "true" against the boolean `true`.
            if (flags.all !== undefined && flags.all !== true) {
                throw new InputError('--all takes no value');
            }
            const all = flags.all === true;
            let maxExamples;
            if (typeof flags['max-examples'] === 'string') {
                maxExamples = Number(flags['max-examples']);
                if (!Number.isInteger(maxExamples) || maxExamples < 0) {
                    throw new InputError('--max-examples must be a non-negative integer');
                }
            }
            const packet = buildContextPacket({ bindingsPath, componentType, surface, all, maxExamples });
            emit(makeEnvelope('context', [], { packet }));
            return 0;
        }
        if (command === 'brief validate') {
            const bindings = loadBindings(requireString(flags, 'bindings'));
            const briefPath = requireString(flags, 'brief');
            const brief = validateBrief(briefPath, bindings);
            // Shape validation only, per spec §4.4 -- this command never gates a
            // build, so it always exits 0 once the brief is well-formed. Whether
            // its evidence still resolves *at delivery time* (a file could be
            // deleted after this check) is `wos delivery validate`'s job, not
            // this one's.
            emit(makeEnvelope('brief validate', [], { brief }));
            return 0;
        }
        if (command === 'contract validate') {
            const bindings = loadBindings(requireString(flags, 'bindings'));
            const briefPath = requireString(flags, 'brief');
            const contractPath = requireString(flags, 'contract');
            const { contract } = validateContract({ contractPath, briefPath, bindings });
            emit(makeEnvelope('contract validate', [], { contract }));
            return 0;
        }
        if (command === 'run start') {
            const briefPath = requireString(flags, 'brief');
            const bindingsPath = requireString(flags, 'bindings');
            const { runId, dir } = runStart({ briefPath, bindingsPath });
            emit(makeEnvelope('run start', [], { runId, dir }));
            return 0;
        }
        if (command === 'run status') {
            const bindings = loadBindings(requireString(flags, 'bindings'));
            const runId = requireString(flags, 'run');
            // Informational, like `wos index *`: it reports whether the run's
            // manifest still verifies, it does not itself gate a build. `wos
            // delivery validate` (Task 5) is the command that turns a tampered
            // manifest into a failing exit code.
            const status = runStatus(runId, bindings.root);
            emit(makeEnvelope('run status', [], { status }));
            return 0;
        }
        if (command === 'run submit') {
            const bindingsPath = requireString(flags, 'bindings');
            const runId = requireString(flags, 'run');
            // Both flags are independently optional so a writer submitting
            // candidates and a curator submitting findings never have to coordinate
            // a single combined call -- but at least one has to be present, or this
            // command has nothing to do.
            if (flags.candidates === undefined && flags.curator === undefined) {
                throw new InputError('run submit requires --candidates or --curator');
            }
            const written = {};
            if (flags.candidates !== undefined) {
                const briefPath = requireString(flags, 'brief');
                const contractPath = requireString(flags, 'contract');
                const candidatesPath = requireString(flags, 'candidates');
                const result = submitCandidates({ runId, bindingsPath, briefPath, contractPath, candidatesPath });
                written.candidates = result.written;
            }
            if (flags.curator !== undefined) {
                const curatorPath = requireString(flags, 'curator');
                const result = submitCurator({ runId, bindingsPath, curatorPath });
                written.curator = result.written;
            }
            emit(makeEnvelope('run submit', [], { runId, written }));
            return 0;
        }
        if (command === 'budget check') {
            const bindingsPath = requireString(flags, 'bindings');
            const runId = requireString(flags, 'run');
            const briefPath = requireString(flags, 'brief');
            const contractPath = requireString(flags, 'contract');
            const { report, findings } = checkBudget({ runId, bindingsPath, briefPath, contractPath });
            emit(makeEnvelope('budget check', findings, { runId, report }));
            // Gates like `lint`: a candidate that would need truncation is a
            // finding, not just information, since it is exactly the fact
            // `delivery validate`'s "truncation checked" condition (spec §4.5)
            // depends on this command having surfaced.
            return findings.length > 0 ? 1 : 0;
        }
        if (command === 'delivery validate') {
            const bindingsPath = requireString(flags, 'bindings');
            const runId = requireString(flags, 'run');
            const briefPath = requireString(flags, 'brief');
            const contractPath = requireString(flags, 'contract');
            const { record, findings } = validateDelivery({ runId, bindingsPath, briefPath, contractPath });
            emit(makeEnvelope('delivery validate', findings, { runId, record }));
            // The only command allowed to emit this exit-code/verdict pairing:
            // QUALIFIED is 0, both reject verdicts are 1 -- never 2, since a
            // rejected run is a valid outcome of valid input, not invalid input.
            return record.verdict === 'QUALIFIED' ? 0 : 1;
        }
        if (command === 'key check') {
            const bindings = loadBindings(requireString(flags, 'bindings'));
            const key = requireString(flags, 'key');
            const text = flags.text === undefined ? undefined : requireString(flags, 'text');
            const indexPath = flags.index === undefined ? undefined : requireString(flags, 'index');
            let threshold;
            if (typeof flags.threshold === 'string') {
                threshold = Number(flags.threshold);
                if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
                    throw new InputError('--threshold must be a number in (0, 1]');
                }
            }
            const { result, findings } = checkKey({ bindings, key, text, indexPath, threshold });
            emit(makeEnvelope('key check', findings, { result }));
            // Only pattern/slug violations gate the exit code, same as `wos
            // lint`'s severity split: a near-duplicate is a `warn` a writer can
            // weigh and override, not a hard block on proposing the key.
            const errorCount = findings.filter((f) => f.severity === 'error').length;
            return errorCount > 0 ? 1 : 0;
        }
        if (command === 'mcp serve') {
            // Wires readline over stdin/stdout and returns immediately -- the
            // process itself stays alive because stdin stays open (a normal
            // long-lived stdio server), the same way returning 0 here does not
            // cut the event loop short. Spec §6: no workflow/verdict logic lives
            // past this point, only the four read-only tools src/mcp/server.ts
            // wraps around already-tested kernel functions.
            runServer();
            return 0;
        }
        throw new InputError(`unknown command: ${command}`);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        emit({ command: 'error', verdict: 'ERROR', findings: [], meta: { message } });
        return error instanceof InputError ? error.exitCode : 2;
    }
}
function isEntryPoint(argv1) {
    if (argv1 === undefined)
        return false;
    try {
        return fileURLToPath(import.meta.url) === realpathSync(resolve(argv1));
    }
    catch {
        return false;
    }
}
if (isEntryPoint(process.argv[1])) {
    process.exitCode = await main(process.argv.slice(2));
}
