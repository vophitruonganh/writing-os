// Plugin structure test — the deliverable that matters for Task 2 (spec §5.1).
//
// A plugin with a component directory in the wrong place, or an agent that
// declares a forbidden frontmatter field, LOADS ANYWAY: Claude Code silently
// drops the misplaced directory instead of erroring (gotcha 1), and rejects
// only the specific field rather than refusing the whole plugin (gotcha 5).
// A failure class that reports success is the worst kind, so these
// assertions are a gate rather than a line in prose.
//
// Tests 5 through 8 below cover components (skills, agents, hooks) that
// later tasks in the Phase C plan add. They must hold vacuously today --
// iterate an empty list and pass -- rather than skip, or they would keep
// passing silently after the real files never arrive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const PLUGIN_ROOT = 'plugin';
const CLAUDE_PLUGIN_DIR = join(PLUGIN_ROOT, '.claude-plugin');
// The marketplace root is the repository root: `/plugin marketplace add <git-url>`
// looks for `.claude-plugin/marketplace.json` at the top of the cloned repo, so a
// manifest parked in a `marketplace/` subdirectory is never found at all -- the add
// fails outright rather than loading something wrong. That also puts `plugin/` inside
// the marketplace root, which is why the entry can use a plain `./plugin` source.
const MARKETPLACE_ROOT = '.';

type PluginManifest = {
  name?: unknown;
  version?: unknown;
  description?: unknown;
  author?: unknown;
};

type MarketplaceEntry = { name?: unknown; source?: unknown; description?: unknown };
type MarketplaceManifest = { name?: unknown; owner?: unknown; plugins?: MarketplaceEntry[] };

function listDirs(path: string): string[] {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

function listEntries(path: string): string[] {
  if (!existsSync(path)) return [];
  return readdirSync(path).sort();
}

// YAML frontmatter is parsed at the level this repo needs -- top-level keys
// only, tolerant of multi-line folded values -- rather than pulling in a
// YAML dependency the kernel's zero-runtime-deps rule forbids. A top-level
// key has no leading whitespace; a folded continuation line always does.
function frontmatterBlock(content: string): string | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  return match ? match[1]! : null;
}

function topLevelKeys(block: string): string[] {
  return block
    .split('\n')
    .filter((line) => /^[a-zA-Z_-]+:/.test(line))
    .map((line) => line.split(':')[0]!.trim());
}

// Reads a single top-level frontmatter key's value on its own line, e.g.
// `disallowedTools: Write, Edit` -> "Write, Edit". Only the key/value shapes
// this repo's agent files actually use are supported -- no folding, no
// nested structures -- for the same reason topLevelKeys() stays this
// simple: pulling in a YAML parser to read two agent files would violate
// the kernel's zero-runtime-deps rule for a convenience this repo doesn't
// need.
function topLevelValue(block: string, key: string): string | null {
  const line = block.split('\n').find((l) => new RegExp(`^${key}:`).test(l));
  return line ? line.slice(line.indexOf(':') + 1).trim() : null;
}

function agentFiles(): string[] {
  const dir = join(PLUGIN_ROOT, 'agents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => join(dir, f))
    .sort();
}

function skillDirs(): string[] {
  const dir = join(PLUGIN_ROOT, 'skills');
  if (!existsSync(dir)) return [];
  return listDirs(dir).map((d) => join(dir, d));
}

// Recursively collects every "command" string value out of hooks.json, at
// any nesting depth -- the schema nests hooks under event name and matcher,
// and a shallow scan would miss commands one PostToolUse entry adds later.
function hookCommands(value: unknown): string[] {
  if (typeof value === 'string') return [];
  if (Array.isArray(value)) return value.flatMap(hookCommands);
  if (value && typeof value === 'object') {
    const out: string[] = [];
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'command' && typeof v === 'string') out.push(v);
      else out.push(...hookCommands(v));
    }
    return out;
  }
  return [];
}

test('plugin/.claude-plugin/ contains plugin.json and nothing else', () => {
  assert.ok(existsSync(CLAUDE_PLUGIN_DIR), `expected ${CLAUDE_PLUGIN_DIR} to exist`);
  assert.deepEqual(
    listEntries(CLAUDE_PLUGIN_DIR),
    ['plugin.json'],
    'a component directory placed inside .claude-plugin/ loads with its contents silently missing (spec §5.1 gotcha 1)',
  );
});

test('plugin.json parses and carries name, version, description, author', () => {
  const raw = readFileSync(join(CLAUDE_PLUGIN_DIR, 'plugin.json'), 'utf8');
  const manifest = JSON.parse(raw) as PluginManifest;
  assert.equal(typeof manifest.name, 'string');
  assert.equal(typeof manifest.version, 'string');
  assert.equal(typeof manifest.description, 'string');
  assert.equal(typeof manifest.author, 'object');
});

test('component directories live at plugin/, not under .claude-plugin/', () => {
  const misplaced = ['agents', 'commands', 'skills', 'hooks'].filter((name) =>
    existsSync(join(CLAUDE_PLUGIN_DIR, name)),
  );
  assert.deepEqual(misplaced, [], `found component directories nested under ${CLAUDE_PLUGIN_DIR}`);
});

test('no CLAUDE.md at plugin root', () => {
  // Not loaded as context (spec §5.1 gotcha 2) -- its presence would be a
  // lie about where a reader should look for plugin instructions.
  assert.ok(
    !existsSync(join(PLUGIN_ROOT, 'CLAUDE.md')),
    'plugin/CLAUDE.md is never loaded as context; instructions belong in a skill',
  );
});

test('every plugin/skills/*/ contains a SKILL.md', () => {
  const missing = skillDirs().filter((dir) => !existsSync(join(dir, 'SKILL.md')));
  assert.deepEqual(missing, [], `these skill directories have no SKILL.md: ${missing.join(', ')}`);
});

test('every file under plugin/agents/ has YAML frontmatter with name and description', () => {
  const missing: string[] = [];
  for (const file of agentFiles()) {
    const block = frontmatterBlock(readFileSync(file, 'utf8'));
    const keys = block ? topLevelKeys(block) : [];
    if (!keys.includes('name') || !keys.includes('description')) missing.push(file);
  }
  assert.deepEqual(missing, [], `these agent files are missing name/description frontmatter: ${missing.join(', ')}`);
});

test('no agent frontmatter contains hooks, mcpServers, or permissionMode', () => {
  // Plugin-shipped agents don't support these fields for security reasons
  // (confirmed against the live plugins reference); Claude Code rejects
  // them at load. disallowedTools is the supported equivalent.
  const offenders: string[] = [];
  for (const file of agentFiles()) {
    const block = frontmatterBlock(readFileSync(file, 'utf8'));
    const keys = block ? topLevelKeys(block) : [];
    for (const forbidden of ['hooks', 'mcpServers', 'permissionMode']) {
      if (keys.includes(forbidden)) offenders.push(`${file}: ${forbidden}`);
    }
  }
  assert.deepEqual(offenders, [], `forbidden frontmatter field present: ${offenders.join(', ')}`);
});

// Task 3 (spec §5.2): the writer/curator separation is mechanical, not a
// matter of the curator's instructions being well-behaved. This assertion
// is written to fail hard -- not vacuously -- because the file it checks
// is exactly the deliverable Task 3 adds; a curator agent that exists but
// forgot the tool restriction is worse than no curator agent, since it
// would look separated while still being able to edit copy it is supposed
// to judge independently.
test('copy-curator.md declares disallowedTools including Write, Edit, and NotebookEdit', () => {
  const file = join(PLUGIN_ROOT, 'agents', 'copy-curator.md');
  assert.ok(
    existsSync(file),
    `expected ${file} to exist -- the curator must be mechanically, not just instructionally, unable to edit copy`,
  );
  const block = frontmatterBlock(readFileSync(file, 'utf8'));
  assert.ok(block, `${file} is missing YAML frontmatter`);
  const value = topLevelValue(block!, 'disallowedTools');
  assert.ok(value, `${file} frontmatter is missing disallowedTools`);
  const tools = value!.split(',').map((t) => t.trim());
  assert.ok(tools.includes('Write'), `${file} disallowedTools must include Write, got: ${value}`);
  assert.ok(tools.includes('Edit'), `${file} disallowedTools must include Edit, got: ${value}`);
  assert.ok(
    tools.includes('NotebookEdit'),
    `${file} disallowedTools must include NotebookEdit, got: ${value}`,
  );
});

test('every script path in plugin/hooks/hooks.json starts with ${CLAUDE_PLUGIN_ROOT}', () => {
  const hooksPath = join(PLUGIN_ROOT, 'hooks', 'hooks.json');
  if (!existsSync(hooksPath)) return; // vacuous until Task 5 adds the hook
  const config = JSON.parse(readFileSync(hooksPath, 'utf8')) as unknown;
  const commands = hookCommands(config);
  assert.ok(commands.length > 0, 'expected hooks.json to declare at least one command');
  const bad = commands.filter((cmd) => !cmd.replace(/^"/, '').startsWith('${CLAUDE_PLUGIN_ROOT}'));
  assert.deepEqual(bad, [], `hook command has a non-portable path (spec §5.1 gotcha 4): ${bad.join(', ')}`);
});

test('marketplace.json parses and lists the plugin by its plugin.json name', () => {
  const marketplacePath = join(MARKETPLACE_ROOT, '.claude-plugin', 'marketplace.json');
  const manifestPath = join(CLAUDE_PLUGIN_DIR, 'plugin.json');
  assert.ok(existsSync(marketplacePath), `expected ${marketplacePath} to exist`);
  const marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8')) as MarketplaceManifest;
  const plugin = JSON.parse(readFileSync(manifestPath, 'utf8')) as PluginManifest;
  assert.equal(typeof marketplace.name, 'string');
  assert.equal(typeof marketplace.owner, 'object');
  assert.ok(Array.isArray(marketplace.plugins), 'expected marketplace.json to declare a plugins array');
  const names = (marketplace.plugins ?? []).map((p) => p.name);
  assert.ok(names.includes(plugin.name), `expected marketplace.json plugins[] to list "${String(plugin.name)}"`);
});

// A wrong source type, or a `git-subdir` entry missing its required `url`
// or `path`, currently commits green and only fails at install time on
// someone else's machine -- the same silently-broken-load class this test
// file exists to gate. See
// https://code.claude.com/docs/en/plugin-marketplaces for the source shapes.
test('marketplace.json plugin entries declare a valid source shape', () => {
  const marketplacePath = join(MARKETPLACE_ROOT, '.claude-plugin', 'marketplace.json');
  const marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8')) as MarketplaceManifest;
  const validSourceTypes = new Set(['github', 'url', 'git-subdir', 'npm', 'archive']);
  for (const entry of marketplace.plugins ?? []) {
    const label = `plugin "${String(entry.name)}"`;
    const source = entry.source;
    if (typeof source === 'string') {
      assert.ok(
        source.startsWith('./') && !source.includes('..'),
        `${label} string source must be a local relative path (./...) without ..: ${source}`,
      );
      continue;
    }
    assert.ok(source !== null && typeof source === 'object', `${label} source must be a string or an object`);
    const sourceObj = source as Record<string, unknown>;
    assert.ok(
      validSourceTypes.has(sourceObj.source as string),
      `${label} source.source must be one of ${[...validSourceTypes].join(', ')}, got ${String(sourceObj.source)}`,
    );
    if (sourceObj.source === 'git-subdir') {
      assert.equal(typeof sourceObj.url, 'string', `${label} git-subdir source requires a string url`);
      assert.equal(typeof sourceObj.path, 'string', `${label} git-subdir source requires a string path`);
    }
  }
});

test('.claude-plugin/ at the repo root contains only marketplace.json', () => {
  const dir = join(MARKETPLACE_ROOT, '.claude-plugin');
  assert.deepEqual(listEntries(dir), ['marketplace.json']);
});

test('plugin.json is valid JSON, not JSONC -- Claude Code parses it as strict JSON', () => {
  // Unlike the kernel's own config (writing/*.jsonc, JSONC by 4.1's locked
  // decision), plugin.json and marketplace.json are read by Claude Code's
  // own loader, which the live plugins reference documents as standard
  // JSON with no comment support. A stray // comment here would be a
  // silent plugin-load failure, not a lint error.
  const raw = readFileSync(join(CLAUDE_PLUGIN_DIR, 'plugin.json'), 'utf8');
  // A `//` comment marker is only a JSONC leak when it isn't part of a URL
  // scheme like "https://" inside a string value -- match `//` not preceded
  // by `:`, which is exactly the shape a `// comment` starts with.
  assert.doesNotMatch(raw, /[^:]\/\//, 'plugin.json must not contain JSONC-style comments');
  assert.doesNotThrow(() => JSON.parse(raw));
});

// Task 7 (spec §5.1 DoD): every earlier assertion above is a shape check --
// "every skill has a SKILL.md", "every agent has frontmatter" -- and holds
// vacuously true if a whole component directory is deleted, because an
// empty list has no missing SKILL.md to report. That is exactly the
// silently-shrinking-plugin failure mode this file exists to gate, so the
// set of agents, skills, and commands is pinned exactly: removing one (or
// adding one without updating this list) must fail loud, not pass quiet.
test('plugin declares exactly the expected set of agents', () => {
  assert.deepEqual(
    listEntries(join(PLUGIN_ROOT, 'agents')),
    ['copy-curator.md', 'copy-writer.md'],
    'the agent set changed -- update this expected list in the same commit, or a deleted agent would pass silently',
  );
});

test('plugin declares exactly the expected set of skills', () => {
  assert.deepEqual(
    listDirs(join(PLUGIN_ROOT, 'skills')),
    ['copy-patterns', 'style-en', 'style-vi'],
    'the skill set changed -- update this expected list in the same commit, or a deleted skill would pass silently',
  );
});

test('plugin declares exactly the expected set of commands', () => {
  assert.deepEqual(
    listEntries(join(PLUGIN_ROOT, 'commands')),
    ['copy-audit.md', 'copy-generate.md', 'copy-learn.md', 'copy-why.md'],
    'the command set changed -- update this expected list in the same commit, or a deleted command would pass silently',
  );
});

test('every copy-patterns reference file exists and is non-empty', () => {
  const dir = join(PLUGIN_ROOT, 'skills', 'copy-patterns', 'references');
  const expected = ['confirmation-dialog.md', 'cta.md', 'empty-state.md', 'error.md'];
  assert.deepEqual(
    listEntries(dir),
    expected,
    'the copy-patterns reference set changed -- update this expected list in the same commit',
  );
  for (const file of expected) {
    const content = readFileSync(join(dir, file), 'utf8').trim();
    assert.ok(content.length > 0, `${join(dir, file)} exists but is empty`);
  }
});

test('the structure gate can fail -- planting a stray file inside .claude-plugin/ would be caught', () => {
  // Guards the gate itself: prove the assertion in test 1 is not
  // vacuously true because listEntries() always returns an empty array.
  assert.equal(statSync(join(CLAUDE_PLUGIN_DIR, 'plugin.json')).isFile(), true);
  const entries = listEntries(CLAUDE_PLUGIN_DIR);
  assert.ok(entries.length >= 1);
  assert.ok(!entries.includes('agents'), 'sanity check would have failed if agents/ were nested here');
});

// The plugin ships the kernel inside itself (`plugin/bin/`), so a consumer
// installs one thing and nothing else. That only works while the bundle stays
// in step with `src/` -- a stale bundle would dispatch an older command set
// and fail in the user's editor, not here, which is the wrong place to find
// out. `make bundle` refreshes it; these tests fail when someone forgets.
test('the plugin ships a runnable kernel', () => {
  assert.ok(
    existsSync('plugin/bin/cli.js'),
    'plugin/bin/cli.js is missing -- run `make bundle`',
  );
});

test('the bundled kernel dispatches every command the source does', () => {
  const source = readFileSync('src/cli.ts', 'utf8');
  const bundled = readFileSync('plugin/bin/cli.js', 'utf8');
  const commands = [...source.matchAll(/command === '([a-z]+(?: [a-z]+)?)'/g)].map((m) => m[1]!);
  assert.ok(commands.length >= 10, 'parsed too few commands from src/cli.ts');
  const missing = commands.filter((c) => !bundled.includes(`'${c}'`) && !bundled.includes(`"${c}"`));
  assert.deepEqual(missing, [], 'the bundled kernel is stale -- run `make bundle`');
});

test('the bundled kernel needs nothing from node_modules', () => {
  // Zero runtime dependencies is what makes bundling viable at all: the whole
  // kernel is a tree of .js files importing only node: builtins.
  const offenders: string[] = [];
  for (const file of readdirSync('plugin/bin')) {
    if (!file.endsWith('.js')) continue;
    const source = readFileSync(join('plugin/bin', file), 'utf8');
    for (const match of source.matchAll(/from\s+['"]([^.'"][^'"]*)['"]/g)) {
      if (!match[1]!.startsWith('node:')) offenders.push(`${file}: ${match[1]}`);
    }
  }
  assert.deepEqual(offenders, [], 'the bundled kernel imports something outside node: builtins');
});

test('the edit hook runs the bundled kernel, not a globally installed one', () => {
  const script = readFileSync('plugin/scripts/lint-if-i18n.sh', 'utf8');
  assert.ok(
    /WOS_BIN="\$\{WOS_BIN:-node .*bin\/cli\.js\}"/.test(script),
    'the hook should default to the kernel shipped inside the plugin',
  );
});

// The bundled kernel is ESM. Node only falls back to sniffing a .js file for
// ESM syntax when it finds NO package.json above it -- once one exists, its
// `type` field decides, and a missing `type` (or `"commonjs"`) makes every
// `import` a syntax error. Claude Code installs plugins under `~/.claude/`,
// which ships its own `package.json` declaring `"type": "commonjs"`, so the
// nearest manifest above an installed plugin says CommonJS and the kernel dies
// on its first line. Running the same tree out of a directory with no
// package.json ancestor -- a scratch copy, or this repo, whose root manifest
// happens to say `"type": "module"` -- passes, which is exactly why this went
// unnoticed until someone installed it for real.
test('the bundled kernel runs even when the nearest package.json above it says commonjs', () => {
  const home = mkdtempSync(join(tmpdir(), 'wos-plugin-cjs-'));
  try {
    // Reproduce the install layout: a CommonJS manifest above the plugin copy.
    writeFileSync(join(home, 'package.json'), '{"name":"claude-home","type":"commonjs"}\n');
    const installed = join(home, 'plugins', 'cache', 'm', 'writing-os', '0.1.0');
    mkdirSync(installed, { recursive: true });
    cpSync(PLUGIN_ROOT, installed, { recursive: true });

    // `lint` with no --bindings is an input error: the kernel is expected to
    // emit its ERROR envelope. Anything about failing to load an ES module
    // means it never got far enough to parse flags at all.
    const run = spawnSync(process.execPath, [join(installed, 'bin', 'cli.js'), 'lint'], {
      encoding: 'utf8',
    });
    const output = `${run.stdout}${run.stderr}`;
    assert.ok(
      !/Failed to load the ES module|Cannot use import statement/.test(output),
      `the installed plugin could not load its own kernel:\n${output}`,
    );
    assert.match(output, /"verdict": "ERROR"/, `expected the kernel's error envelope, got:\n${output}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('plugin/package.json declares type module and pulls in no dependencies', () => {
  const manifestPath = join(PLUGIN_ROOT, 'package.json');
  assert.ok(existsSync(manifestPath), 'the plugin needs its own package.json to pin ESM resolution');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  assert.equal(manifest.type, 'module');
  // A dependency here would reintroduce an install step and undo the whole
  // reason the kernel can be bundled at all (spec principle 7).
  assert.equal(manifest.dependencies, undefined, 'the bundled plugin must stay dependency-free');
});
