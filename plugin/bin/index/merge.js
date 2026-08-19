// Multi-bindings unified index (spec §7.2, Phase F task F4): `wos index
// build` calling this instead of `buildIndex` (src/index/build.ts) when the
// caller passes more than one `--bindings`, so a `product` column that
// already existed on every row of a single-product index now spans several
// products in one SQLite file. Kept as its own module rather than folded
// into build.ts so the common single-bindings path (tested extensively
// there already) is untouched -- this file only has to get the N-product
// case right.
import { loadBindings } from "../config/bindings.js";
import { readCorpus } from "../corpus/reader.js";
import { tokenize } from "../corpus/tokenize.js";
import { makeEnvelope } from "../envelope.js";
import { InputError } from "../errors.js";
import { createSchema, openDb, resolveComponentType } from "./schema.js";
export function buildMergedIndex(options) {
    if (options.bindingsPaths.length < 2) {
        // A single path has a dedicated, already-tested implementation
        // (buildIndex) -- this function exists for the N>=2 case only, so a
        // caller reaching it with fewer paths is a wiring bug in the caller, not
        // a legitimate zero/one-product build.
        throw new InputError('buildMergedIndex requires at least two --bindings');
    }
    const bindingsList = options.bindingsPaths.map((path) => loadBindings(path));
    const db = openDb(options.dbPath);
    try {
        db.exec('BEGIN');
        try {
            createSchema(db);
            const insertString = db.prepare('INSERT INTO strings (id, product, locale, file, key, text, char_len, component_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
            const insertToken = db.prepare('INSERT INTO tokens (string_id, token) VALUES (?, ?)');
            const insertMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)');
            let id = 0;
            let tokenCount = 0;
            // Bindings are processed in the order the caller passed --bindings,
            // and each product's own readCorpus() result is already sorted
            // (locale, file, key) -- so row ids are a deterministic function of
            // input order alone, never of filesystem iteration order, which is
            // what makes two builds over the same --bindings byte-for-byte
            // reproducible in row content.
            for (const bindings of bindingsList) {
                for (const record of readCorpus(bindings)) {
                    id++;
                    const text = record.text.normalize('NFC');
                    const componentType = resolveComponentType(bindings.componentMap, record.key);
                    insertString.run(id, record.product, record.locale, record.file, record.key, text, [...text].length, componentType);
                    for (const token of [...new Set(tokenize(text))].sort()) {
                        insertToken.run(id, token);
                        tokenCount++;
                    }
                }
            }
            const products = bindingsList.map((b) => b.product);
            // `meta.k` is a primary key, so a merged build cannot reuse build.ts's
            // single 'product' row -- 'products' carries the whole list instead,
            // in the same --bindings order as everything else here.
            insertMeta.run('products', products.join(','));
            insertMeta.run('schema_version', '1');
            db.exec('COMMIT');
            return makeEnvelope('index build', [], {
                products,
                strings: id,
                tokens: tokenCount,
                db: options.dbPath,
            });
        }
        catch (error) {
            try {
                db.exec('ROLLBACK');
            }
            catch {
                // Mirrors build.ts's identical guard: rollback can itself fail if
                // the transaction never opened, and the original error is what the
                // caller needs to see.
            }
            throw error;
        }
    }
    finally {
        db.close();
    }
}
