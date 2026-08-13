import { realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError } from './errors.ts';
import { emit, makeEnvelope } from './envelope.ts';
import { loadBindings } from './config/bindings.ts';
import { buildIndex } from './index/build.ts';
import { queryTerm, querySimilar } from './index/query.ts';
import { buildReport, DEFAULT_MAX_CLUSTER_SIZE } from './index/report.ts';
import { renderMarkdown } from './index/markdown.ts';
import { compileGlossary } from './glossary/compile.ts';
import { runLint } from './lint/run.ts';

export type ParsedArgs = {
  positionals: string[];
  flags: Record<string, string | boolean>;
};

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('-')) {
      positionals.push(arg);
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new InputError(`unsupported short flag: ${arg}`);
    }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) {
      flags[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[body] = next;
      i++;
    } else {
      flags[body] = true;
    }
  }
  return { positionals, flags };
}

export function requireString(flags: Record<string, string | boolean>, name: string): string {
  const value = flags[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw new InputError(`missing required flag: --${name}`);
  }
  return value;
}

export async function main(argv: string[]): Promise<number> {
  try {
    const { positionals, flags } = parseArgs(argv);
    const command = positionals.join(' ');
    if (command === '' || flags.help === true) {
      emit(
        makeEnvelope('help', [], {
          commands: ['index build', 'index query', 'index report', 'glossary compile', 'lint'],
        }),
      );
      return 0;
    }
    if (command === 'index build') {
      const envelope = buildIndex({
        bindingsPath: requireString(flags, 'bindings'),
        dbPath: requireString(flags, 'out'),
      });
      emit(envelope);
      return 0;
    }
    if (command === 'index query') {
      const dbPath = requireString(flags, 'db');
      if (typeof flags.similar === 'string') {
        const threshold = typeof flags.threshold === 'string' ? Number(flags.threshold) : 0.6;
        if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
          throw new InputError('--threshold must be a number in (0, 1]');
        }
        emit(querySimilar(dbPath, flags.similar, threshold));
        return 0;
      }
      emit(queryTerm(dbPath, requireString(flags, 'term')));
      return 0;
    }
    if (command === 'index report') {
      const threshold = typeof flags.threshold === 'string' ? Number(flags.threshold) : 0.6;
      const dfCutoff = typeof flags['df-cutoff'] === 'string' ? Number(flags['df-cutoff']) : 0.2;
      if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
        throw new InputError('--threshold must be a number in (0, 1]');
      }
      if (!Number.isFinite(dfCutoff) || dfCutoff <= 0 || dfCutoff > 1) {
        throw new InputError('--df-cutoff must be a number in (0, 1]');
      }
      const maxClusterSize =
        typeof flags['max-cluster-size'] === 'string'
          ? Number(flags['max-cluster-size'])
          : DEFAULT_MAX_CLUSTER_SIZE;
      if (!Number.isInteger(maxClusterSize) || maxClusterSize < 1) {
        throw new InputError('--max-cluster-size must be an integer >= 1');
      }
      const { envelope, model } = buildReport(
        requireString(flags, 'db'),
        requireString(flags, 'bindings'),
        threshold,
        dfCutoff,
        maxClusterSize,
      );
      if (flags.format === 'md') {
        process.stdout.write(renderMarkdown(model));
        return 0;
      }
      emit(envelope);
      return 0;
    }
    if (command === 'glossary compile') {
      const bindings = loadBindings(requireString(flags, 'bindings'));
      const glossary = compileGlossary(bindings);
      if (typeof flags.out === 'string') {
        writeFileSync(flags.out, JSON.stringify(glossary, null, 2) + '\n');
        emit(
          makeEnvelope('glossary compile', [], {
            product: bindings.product,
            hash: glossary.hash,
            terms: glossary.terms.length,
            out: flags.out,
          }),
        );
        return 0;
      }
      emit(
        makeEnvelope('glossary compile', [], {
          product: bindings.product,
          glossary,
        }),
      );
      return 0;
    }
    if (command === 'lint') {
      const bindingsPath = requireString(flags, 'bindings');
      // src/lint/baseline.ts (Task 7) does not exist yet: nothing suppresses
      // findings against this path today, so accepting it and reporting it
      // in meta.baseline would tell a reader a ratchet is in force when it
      // is not. Refuse instead of threading a path that is never read.
      if (flags.baseline !== undefined) {
        throw new InputError('--baseline is not implemented yet');
      }
      const { envelope, errorCount } = runLint({ bindingsPath });
      emit(envelope);
      // The first kernel command that can gate a build: an `error`-severity
      // finding exits 1, distinct from the `2` reserved for invalid input.
      // `wos index *` above is purely informational and never does this --
      // this is the line where `wos` stops being a reporting tool.
      return errorCount > 0 ? 1 : 0;
    }
    throw new InputError(`unknown command: ${command}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit({ command: 'error', verdict: 'ERROR', findings: [], meta: { message } });
    return error instanceof InputError ? error.exitCode : 2;
  }
}

function isEntryPoint(argv1: string | undefined): boolean {
  if (argv1 === undefined) return false;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(resolve(argv1));
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
