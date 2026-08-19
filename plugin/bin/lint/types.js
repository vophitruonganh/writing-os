// Config wins over the rule's own opinion; the rule's opinion is only the
// fallback when config says nothing about this id.
export function resolveSeverity(bindings, rule) {
    return bindings.lint.severity[rule.id] ?? rule.defaultSeverity;
}
