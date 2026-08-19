import { readdirSync } from 'node:fs';
import { join } from 'node:path';
function escapeRegExp(input) {
    return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function segmentMatches(segment, name) {
    if (!segment.includes('*'))
        return segment === name;
    const pattern = segment.split('*').map(escapeRegExp).join('[^/]*');
    return new RegExp(`^${pattern}$`).test(name);
}
export function expandPattern(root, pattern) {
    const segments = pattern.split('/').filter((s) => s.length > 0);
    let current = [root];
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        const isLast = i === segments.length - 1;
        const next = [];
        for (const dir of current) {
            let entries;
            try {
                entries = readdirSync(dir, { withFileTypes: true });
            }
            catch {
                continue;
            }
            entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            for (const entry of entries) {
                if (!segmentMatches(segment, entry.name))
                    continue;
                if (isLast ? entry.isFile() : entry.isDirectory())
                    next.push(join(dir, entry.name));
            }
        }
        current = next;
    }
    return current.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
export function substituteLocale(pattern, locale) {
    return pattern.split('{locale}').join(locale);
}
