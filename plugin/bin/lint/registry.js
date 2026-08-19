import { bannedPhraseRule, placeholderRule } from "./rules/content.js";
import { concatenationTrapRule, duplicateKeyRule, missingLocaleRule, missingVariableRule, } from "./rules/i18n.js";
import { overBudgetRule } from "./rules/length.js";
import { punctuationButtonRule, sentenceCaseButtonRule } from "./rules/style-en.js";
import { canonicalCasingRule, forbiddenSynonymRule } from "./rules/term.js";
// The static rule list `runLint` runs by default. Populated task-by-task as
// each rule family lands (Phase B tasks 3-6: i18n, length/content, term,
// style-en). Sorted by id -- registry order must not be load-bearing for
// output order, since the engine re-sorts findings itself, but a stable
// listing here is still what a reviewer scans top to bottom.
//
// Deliberately free of any import from './run.ts': `run.ts` imports this
// module to get its default rule set, and a reverse edge here would make
// that a cycle.
export const REGISTRY = [
    bannedPhraseRule,
    placeholderRule,
    concatenationTrapRule,
    duplicateKeyRule,
    missingLocaleRule,
    missingVariableRule,
    overBudgetRule,
    punctuationButtonRule,
    sentenceCaseButtonRule,
    canonicalCasingRule,
    forbiddenSynonymRule,
];
