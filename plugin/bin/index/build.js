import { loadBindings } from "../config/bindings.js";
import { readCorpus } from "../corpus/reader.js";
import { tokenize } from "../corpus/tokenize.js";
import { makeEnvelope } from "../envelope.js";
import { createSchema, openDb, resolveComponentType } from "./schema.js";
export function buildIndex(options) {
    const bindings = loadBindings(options.bindingsPath);
    const records = readCorpus(bindings);
    const db = openDb(options.dbPath);
    try {
        db.exec('BEGIN');
        try {
            createSchema(db);
            const insertString = db.prepare('INSERT INTO strings (id, product, locale, file, key, text, char_len, component_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
            const insertToken = db.prepare('INSERT INTO tokens (string_id, token) VALUES (?, ?)');
            const insertMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)');
            let tokenCount = 0;
            records.forEach((record, i) => {
                const id = i + 1;
                const text = record.text.normalize('NFC');
                const componentType = resolveComponentType(bindings.componentMap, record.key);
                insertString.run(id, record.product, record.locale, record.file, record.key, text, [...text].length, componentType);
                for (const token of [...new Set(tokenize(text))].sort()) {
                    insertToken.run(id, token);
                    tokenCount++;
                }
            });
            insertMeta.run('product', bindings.product);
            insertMeta.run('locales', bindings.locales.join(','));
            insertMeta.run('schema_version', '1');
            db.exec('COMMIT');
            return makeEnvelope('index build', [], {
                product: bindings.product,
                locales: bindings.locales,
                strings: records.length,
                tokens: tokenCount,
                db: options.dbPath,
            });
        }
        catch (error) {
            try {
                db.exec('ROLLBACK');
            }
            catch {
                // rollback can itself fail if the transaction was never opened; the
                // original error is what matters to the caller.
            }
            throw error;
        }
    }
    finally {
        db.close();
    }
}
