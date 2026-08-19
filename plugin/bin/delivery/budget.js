// Truncation risk for a run's candidates, computed by the kernel from
// artefacts it already owns: the contract's `length_budget.chars_max`
// (spec §4.4) and the product's default budget for the brief's component
// type (`bindings.budgets`, the same table src/lint/rules/length.ts reads
// for real corpus strings). Whichever is tighter governs -- a contract
// cannot loosen a component's configured budget just by stating a bigger
// number, and a product's default cannot override a brief that deliberately
// asked for less room. Counts code points on NFC-normalised text, never
// `.length`, per spec §4.7's char_len rule -- the same normalisation-form
// bug that once flipped over-budget verdicts on real corpus text is exactly
// as able to flip one on a candidate.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InputError } from "../errors.js";
import { loadBindings } from "../config/bindings.js";
import { validateContract } from "./contract.js";
import { assertBindingsMatchesRun, assertBriefMatchesRun, manifestCandidateHashes, pinContractHash, runStatus, writeOwned, } from "./run.js";
const byCandidateId = (a, b) => a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0;
// Shared with src/lint/run.ts's run-mode lint (both read the same
// `candidates/*.json` files submit.ts writes through writeOwned) so there is
// exactly one place that knows the on-disk shape of a submitted candidate,
// not two copies that could silently drift apart.
export function listSubmittedCandidates(dir) {
    const candidatesDir = join(dir, 'candidates');
    if (!existsSync(candidatesDir))
        return [];
    const files = readdirSync(candidatesDir)
        .filter((name) => name.endsWith('.json'))
        .sort();
    const candidates = [];
    for (const file of files) {
        const raw = JSON.parse(readFileSync(join(candidatesDir, file), 'utf8'));
        candidates.push(...raw);
    }
    return candidates;
}
// A run whose manifest already fails to verify must not accept new evidence
// -- the same principle submit.ts's assertRunIntact applies to candidate and
// curator submissions extends to lint and budget evidence too, since both
// are written into the same manifest-tracked directory.
function assertRunUsable(runId, root) {
    const status = runStatus(runId, root);
    if (!status.manifest.ok) {
        throw new InputError(`run ${runId} failed manifest verification ` +
            `(tampered: ${status.manifest.tampered.length}, unknown: ${status.manifest.unknown.length}, missing: ${status.manifest.missing.length}); ` +
            'refusing to add further evidence');
    }
    return status;
}
function effectiveBudget(contractCharsMax, componentBudget) {
    return componentBudget === undefined ? contractCharsMax : Math.min(contractCharsMax, componentBudget);
}
export function checkBudget(options) {
    const bindings = loadBindings(options.bindingsPath);
    const status = assertRunUsable(options.runId, bindings.root);
    const dir = status.dir;
    // Refused before `bindings.budgets[componentType]` governs this check, and
    // before componentType itself is trusted from `--brief`: a fake brief
    // (component_type retargeted to one with no budget entry) or an edited
    // bindings.jsonc (a loosened budget) must not be able to author what this
    // run gets measured against (Phase D review finding 2 and finding 3).
    assertBriefMatchesRun(status.meta, options.briefPath);
    assertBindingsMatchesRun(status.meta, options.bindingsPath);
    const { contract, brief } = validateContract({
        contractPath: options.contractPath,
        briefPath: options.briefPath,
        bindings,
    });
    let contractBytes;
    try {
        contractBytes = readFileSync(options.contractPath, 'utf8');
    }
    catch {
        throw new InputError(`cannot read contract file: ${options.contractPath}`);
    }
    pinContractHash(dir, status.meta, contractBytes);
    const candidates = listSubmittedCandidates(dir);
    // Writing budget.json for zero candidates would report an empty pass --
    // indistinguishable, to a later reader, from every candidate genuinely
    // fitting its budget. Refusing to write anything at all is what keeps
    // absence of evidence from being read as evidence of absence.
    if (candidates.length === 0) {
        throw new InputError(`run ${options.runId} has no submitted candidates to budget-check`);
    }
    const allowed = effectiveBudget(contract.lengthBudget.charsMax, bindings.budgets[brief.componentType]);
    const entries = candidates
        .map((candidate) => {
        const length = [...candidate.text.normalize('NFC')].length;
        return {
            candidateId: candidate.id,
            locale: candidate.locale,
            length,
            allowed,
            overBudget: length > allowed,
        };
    })
        .sort(byCandidateId);
    const report = { allowed, entries, candidatesHash: manifestCandidateHashes(dir) };
    writeOwned(dir, 'budget.json', JSON.stringify(report, null, 2) + '\n');
    const findings = entries
        .filter((entry) => entry.overBudget)
        .map((entry) => ({
        rule: 'budget/over-budget',
        severity: 'error',
        message: `candidate ${entry.candidateId} is ${entry.length} characters, over the ${entry.allowed}-character budget`,
        locale: entry.locale,
        key: entry.candidateId,
        data: { length: entry.length, allowed: entry.allowed },
    }));
    return { report, findings };
}
