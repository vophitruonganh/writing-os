const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Deterministic pairwise comparison, ordered by product name rather than
// input order, so the same two products fed in either order (or alongside
// other products) produce the identical finding set and order.
function checkCrossProductDrift(products) {
    const findings = [];
    const sorted = [...products].sort((a, b) => byCodeUnit(a.product, b.product));
    for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
            const a = sorted[i];
            const b = sorted[j];
            const bTermsById = new Map(b.glossary.terms.map((term) => [term.id, term]));
            for (const termA of a.glossary.terms) {
                const termB = bTermsById.get(termA.id);
                // A term coined in only one product's glossary is not drift -- it
                // has not been reused (yet), so there is nothing to compare it
                // against.
                if (termB === undefined)
                    continue;
                const locales = new Set([
                    ...Object.keys(termA.canonical),
                    ...Object.keys(termB.canonical),
                ]);
                for (const locale of [...locales].sort(byCodeUnit)) {
                    const canonicalA = termA.canonical[locale];
                    const canonicalB = termB.canonical[locale];
                    // Either product not having ratified a canonical for this locale
                    // yet is absence, not disagreement.
                    if (canonicalA === undefined || canonicalB === undefined)
                        continue;
                    if (canonicalA === canonicalB)
                        continue;
                    findings.push({
                        rule: 'term/cross-product-drift',
                        message: `term "${termA.id}" (${locale}) has different canonicals across products: ` +
                            `"${a.product}" uses "${canonicalA}", "${b.product}" uses "${canonicalB}"`,
                        locale,
                        data: {
                            term: termA.id,
                            products: [a.product, b.product],
                            canonicals: { [a.product]: canonicalA, [b.product]: canonicalB },
                        },
                    });
                }
            }
        }
    }
    return findings.sort((x, y) => byCodeUnit(x.data.term, y.data.term) ||
        byCodeUnit(x.locale ?? '', y.locale ?? '') ||
        byCodeUnit(x.data.products.join(','), y.data.products.join(',')));
}
export const crossProductDriftRule = {
    id: 'term/cross-product-drift',
    defaultSeverity: 'warn',
    check: checkCrossProductDrift,
};
