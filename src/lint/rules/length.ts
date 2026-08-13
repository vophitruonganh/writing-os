// Length budget check. The only rule in this family; kept in its own file
// because it reads a different part of RuleContext (bindings.budgets, not
// the content pack) than everything under rules/content.ts.
import type { Rule, RuleContext, RuleFinding } from '../types.ts';

function checkOverBudget(ctx: RuleContext): RuleFinding[] {
  const findings: RuleFinding[] = [];
  for (const target of ctx.targets) {
    // No matching componentMap pattern -> nothing to budget-check. A key
    // with an unresolved componentType is not "budget-free by mistake"; it
    // simply has no configured budget to measure against.
    if (target.componentType === null) continue;
    const budget = ctx.bindings.budgets[target.componentType];
    if (budget === undefined) continue;

    // Code points on NFC-normalised text, never `.length` (UTF-16 code
    // units) -- run.ts's buildTargets normalises every target's text to NFC
    // before a rule ever sees it, so this is the one place that needs to
    // count correctly, not also re-normalise (spec §4.7's char_len bug).
    const length = [...target.text].length;
    if (length <= budget) continue;

    findings.push({
      rule: 'length/over-budget',
      message: `text is ${length} characters, over the ${budget}-character budget for ${target.componentType}`,
      file: target.file,
      key: target.key,
      locale: target.locale,
      data: { componentType: target.componentType, length, budget },
    });
  }
  return findings;
}

export const overBudgetRule: Rule = {
  id: 'length/over-budget',
  defaultSeverity: 'error',
  check: checkOverBudget,
};
