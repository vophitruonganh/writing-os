function escapeCell(value) {
    return value.split('|').join('\\|').split('\n').join(' ');
}
export function renderMarkdown(model) {
    const lines = [];
    lines.push(`# Corpus report - ${model.product}`);
    lines.push('');
    lines.push(`Strings indexed: ${model.strings}`);
    lines.push('');
    lines.push('## Exact duplicates');
    lines.push('');
    if (model.exactDuplicates.length === 0) {
        lines.push('None found.');
    }
    else {
        lines.push('| Locale | Text | Uses | Keys |');
        lines.push('| --- | --- | --- | --- |');
        for (const entry of model.exactDuplicates) {
            lines.push(`| ${entry.locale} | ${escapeCell(entry.text)} | ${entry.keys.length} | ${escapeCell(entry.keys.join(', '))} |`);
        }
        lines.push('');
        lines.push('These strings are already identical, so there is no canonical to choose, only a key to reuse. Do these first: they need no judgement and they shrink every table below.');
    }
    lines.push('');
    lines.push('## Term variants to ratify');
    lines.push('');
    if (model.nearDuplicates.length === 0) {
        lines.push('None found.');
    }
    else {
        lines.push('| Locale | Variant | Key | Uses |');
        lines.push('| --- | --- | --- | --- |');
        for (const cluster of model.nearDuplicates) {
            for (const variant of cluster.variants) {
                const text = variant.text === cluster.proposedCanonical
                    ? `**${escapeCell(variant.text)}**`
                    : escapeCell(variant.text);
                lines.push(`| ${cluster.locale} | ${text} | ${escapeCell(variant.key)} | ${variant.occurrences} |`);
            }
        }
        lines.push('');
        lines.push('Bold marks the most-used variant, proposed as canonical. Confirm or override.');
    }
    lines.push('');
    lines.push('## Clusters too large to ratify');
    lines.push('');
    if (model.oversizedClusters.length === 0) {
        lines.push('None found.');
    }
    else {
        lines.push('| Locale | Strings | Distinct texts | Example |');
        lines.push('| --- | --- | --- | --- |');
        for (const cluster of model.oversizedClusters) {
            const example = cluster.sample[0]?.text ?? '';
            lines.push(`| ${cluster.locale} | ${cluster.size} | ${cluster.distinctTexts} | ${escapeCell(example)} |`);
        }
        lines.push('');
        lines.push('These grew by chaining: A resembles B and B resembles C, but A and C may not resemble each other. Nothing was dropped, and the full key list is in the JSON report. Split them by hand, or re-run with a higher --threshold to break the chains.');
    }
    lines.push('');
    lines.push('## Keys missing a locale');
    lines.push('');
    if (model.missingLocale.length === 0) {
        lines.push('None found.');
    }
    else {
        lines.push('| Key | Present | Missing |');
        lines.push('| --- | --- | --- |');
        for (const entry of model.missingLocale) {
            lines.push(`| ${escapeCell(entry.key)} | ${entry.presentIn.join(', ')} | ${entry.missingIn.join(', ')} |`);
        }
    }
    lines.push('');
    lines.push('## Placeholders missing a locale');
    lines.push('');
    if (model.missingVariables.length === 0) {
        lines.push('None found.');
    }
    else {
        lines.push('| Key | Placeholder | Present | Missing |');
        lines.push('| --- | --- | --- | --- |');
        for (const entry of model.missingVariables) {
            lines.push(`| ${escapeCell(entry.key)} | ${escapeCell(entry.variable)} | ${entry.presentIn} | ${entry.missingIn} |`);
        }
    }
    lines.push('');
    lines.push('## Over budget');
    lines.push('');
    if (model.lengthOutliers.length === 0) {
        lines.push('None found.');
    }
    else {
        lines.push('| Key | Locale | Component | Chars | Budget |');
        lines.push('| --- | --- | --- | --- | --- |');
        for (const entry of model.lengthOutliers) {
            lines.push(`| ${escapeCell(entry.key)} | ${entry.locale} | ${entry.componentType} | ${entry.charLen} | ${entry.budget} |`);
        }
    }
    lines.push('');
    lines.push('## Length ratio distribution');
    lines.push('');
    const ratios = model.lengthRatios.map((r) => r.ratio).sort((a, b) => a - b);
    if (ratios.length === 0) {
        lines.push('No comparable pairs.');
    }
    else {
        const at = (q) => ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * q))];
        lines.push('| Percentile | Ratio |');
        lines.push('| --- | --- |');
        lines.push(`| p50 | ${at(0.5)} |`);
        lines.push(`| p90 | ${at(0.9)} |`);
        lines.push(`| p99 | ${at(0.99)} |`);
        lines.push('');
        lines.push('Use p90 as the starting threshold for i18n/expansion-ratio in Phase B.');
    }
    lines.push('');
    return lines.join('\n');
}
