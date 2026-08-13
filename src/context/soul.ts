// Loads the two optional, human-authored voice sources a context packet
// folds in: the free-text voice charter (soul.md) and the structured
// context-x-register tone matrix (tone-matrix.jsonc). Both are read here,
// not in bindings.ts, because bindings.ts only knows a path is configured --
// actually reading and validating the file's content belongs next to the
// packet that consumes it, the same separation content.ts already draws
// between "bindings.content.pack is a path" and "loadContentPack reads it".
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bindings } from '../config/bindings.ts';
import { InputError } from '../errors.ts';
import { parseJsonc } from '../config/jsonc.ts';

export type ToneEntry = { context: string; register: string; guidance: string };

// `bindings.soul === null` means "no charter written yet", not an error --
// see the field's doc comment in config/bindings.ts. An empty string reads
// unambiguously as "nothing to say here" to a packet consumer, unlike
// `null`, which would force every caller to branch on presence.
export function loadSoul(bindings: Bindings): string {
  if (bindings.soul === null) return '';
  try {
    return readFileSync(join(bindings.root, bindings.soul), 'utf8');
  } catch {
    throw new InputError(`cannot read soul file: ${bindings.soul}`);
  }
}

// `bindings.toneMatrix === null` means "no matrix written yet" -- an empty
// array, not an error, for the same reason loadSoul returns '' rather than
// throwing: a product mid-adoption must still get a usable (if thinner)
// context packet.
export function loadToneMatrix(bindings: Bindings): ToneEntry[] {
  if (bindings.toneMatrix === null) return [];
  const source = bindings.toneMatrix;
  let raw: string;
  try {
    raw = readFileSync(join(bindings.root, source), 'utf8');
  } catch {
    throw new InputError(`cannot read tone matrix file: ${source}`);
  }
  const parsed = parseJsonc<unknown>(raw, source);
  if (!Array.isArray(parsed)) {
    throw new InputError(`${source}: tone matrix must be an array of entries`);
  }
  return parsed.map((entry, index) => validateToneEntry(entry, index, source));
}

function validateToneEntry(entry: unknown, index: number, source: string): ToneEntry {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new InputError(`${source}: tone entry ${index} must be an object`);
  }
  const candidate = entry as Record<string, unknown>;
  if (typeof candidate.context !== 'string' || candidate.context.length === 0) {
    throw new InputError(`${source}: tone entry ${index}.context must be a non-empty string`);
  }
  if (typeof candidate.register !== 'string' || candidate.register.length === 0) {
    throw new InputError(`${source}: tone entry ${index}.register must be a non-empty string`);
  }
  if (typeof candidate.guidance !== 'string') {
    throw new InputError(`${source}: tone entry ${index}.guidance must be a string`);
  }
  return { context: candidate.context, register: candidate.register, guidance: candidate.guidance };
}

// A tone entry's `context` is matched against the requested component type
// directly, not through a second mapping table -- adding a third vocabulary
// (component type -> tone context -> tone entry) would be a second authority
// for the same idea with no test forcing it to stay in sync. A product wants
// its "error-message" component and its "error-message" tone context to be
// the same word; nothing stops it from choosing otherwise, but the kernel
// does not invent a translation layer between them.
export function resolveTone(entries: ToneEntry[], componentType: string | null): ToneEntry | null {
  if (componentType === null) return null;
  return entries.find((entry) => entry.context === componentType) ?? null;
}
