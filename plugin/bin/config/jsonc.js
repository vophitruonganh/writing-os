import { InputError } from "../errors.js";
export function stripJsonComments(input) {
    const out = input.split('');
    let inString = false;
    let escaped = false;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (inString) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (ch === '"')
                inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === '/' && input[i + 1] === '/') {
            while (i < input.length && input[i] !== '\n') {
                out[i] = ' ';
                i++;
            }
            i--;
            continue;
        }
        if (ch === '/' && input[i + 1] === '*') {
            const end = input.indexOf('*/', i + 2);
            const stop = end === -1 ? input.length : end + 2;
            for (let j = i; j < stop; j++)
                out[j] = input[j] === '\n' ? '\n' : ' ';
            i = stop - 1;
            continue;
        }
    }
    return out.join('');
}
function stripTrailingCommas(input) {
    const out = input.split('');
    let inString = false;
    let escaped = false;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (inString) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (ch === '"')
                inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch !== ',')
            continue;
        let j = i + 1;
        while (j < input.length && /\s/.test(input[j]))
            j++;
        if (input[j] === '}' || input[j] === ']')
            out[i] = ' ';
    }
    return out.join('');
}
export function parseJsonc(input, sourceName) {
    const cleaned = stripTrailingCommas(stripJsonComments(input));
    try {
        return JSON.parse(cleaned);
    }
    catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new InputError(`cannot parse ${sourceName}: ${detail}`);
    }
}
