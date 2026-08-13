// Plain `{name}` placeholder markers, shared by every corpus tool that needs
// to detect one: the near-duplicate/missing-variable report
// (src/index/report.ts) and the i18n/missing-variable lint rule
// (src/lint/rules/i18n.ts). Two independently maintained regexes here would
// be exactly the "multiple authorities for one value" failure -- a drift
// between them would make the report and the lint rule disagree about the
// same corpus.
export const PLACEHOLDER = /\{[a-zA-Z0-9_]+\}/g;
