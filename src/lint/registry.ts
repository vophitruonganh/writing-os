import type { Rule } from './types.ts';

// The static rule list `runLint` runs by default. Populated task-by-task as
// each rule family lands (Phase B tasks 3-6: i18n, length/content, term,
// style-en); Task 2 ships this empty because it is pure engine
// infrastructure -- no rule has a corpus-calibrated fixture yet.
//
// Deliberately free of any import from './run.ts': `run.ts` imports this
// module to get its default rule set, and a reverse edge here would make
// that a cycle.
export const REGISTRY: Rule[] = [];
