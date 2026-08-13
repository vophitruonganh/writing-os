// ci/gitlab-wos-lint.yml has no YAML parser to validate it against -- the
// kernel stays at zero runtime dependencies, and adding one just for a CI
// template test would be backwards. Instead this treats the template as a
// strict text subset and checks it by line/regex inspection, plus a
// node -e smoke check on the extracted shell script. A test that only
// confirms the file exists proves nothing about whether the job actually
// gates merge requests, so every assertion below pins a specific behaviour
// from Task 8's "It must" list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const TEMPLATE_PATH = 'ci/gitlab-wos-lint.yml';
const README_PATH = 'README.md';

function readTemplate(): string {
  return readFileSync(TEMPLATE_PATH, 'utf8');
}

function engineMajor(): string {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { engines: { node: string } };
  const match = /(\d+)/.exec(pkg.engines.node);
  assert.ok(match, `expected package.json engines.node to contain a version number, got ${pkg.engines.node}`);
  return match![1]!;
}

test('the job name is stable', () => {
  const template = readTemplate();
  // A job name that moves between edits breaks every product repo's
  // dashboard filters and any branch-protection rule pinned to it by name.
  assert.match(template, /^wos-lint:\s*$/m, 'expected a top-level job named "wos-lint:"');
});

test('the Node image major version matches package.json engines.node', () => {
  const template = readTemplate();
  const major = engineMajor();
  const imageLine = /^\s*image:\s*node:(\d+)/m.exec(template);
  assert.ok(imageLine, 'expected an "image: node:<major>" line in the job');
  assert.equal(
    imageLine![1],
    major,
    `CI image pins node:${imageLine![1]} but package.json engines.node requires ${major}`,
  );
});

test('the --baseline flag is conditional on writing/lint-baseline.json existing', () => {
  const template = readTemplate();
  // Must not always pass --baseline (the new product has none and should
  // gate at error unconditionally) and must not never pass it (brownfield
  // rollout in Phase E depends on this same template). It has to branch.
  assert.match(
    template,
    /\[\s*-f\s+writing\/lint-baseline\.json\s*\]/,
    'expected a shell existence test for writing/lint-baseline.json',
  );
  assert.match(template, /--baseline/, 'expected --baseline to appear somewhere in the script');
  // The flag must be textually inside the conditional branch, not just
  // present somewhere in the file unconditionally.
  const ifBlock = /if\s*\[\s*-f\s+writing\/lint-baseline\.json\s*\][\s\S]*?fi/.exec(template);
  assert.ok(ifBlock, 'expected an if/fi block guarding the baseline check');
  assert.match(ifBlock![0], /--baseline/, 'expected --baseline inside the conditional branch');
});

test('the job runs on merge requests only', () => {
  const template = readTemplate();
  assert.match(
    template,
    /CI_PIPELINE_SOURCE\s*==\s*"merge_request_event"/,
    'expected the rule to gate on $CI_PIPELINE_SOURCE == "merge_request_event"',
  );
});

test('the rule scopes to i18n paths via changes:', () => {
  const template = readTemplate();
  assert.match(template, /changes:/, 'expected a changes: clause');
  assert.match(template, /locales\/\*\*/, 'expected the locales tree in the changes glob');
  assert.match(template, /writing\/\*\*/, 'expected the writing/ project store in the changes glob');
});

test('the job publishes the JSON envelope as an artifact', () => {
  const template = readTemplate();
  assert.match(template, /artifacts:/, 'expected an artifacts: stanza');
  // The path written by the script and the path declared under artifacts
  // must be the same file, or the artifact will be empty.
  const scriptWrite = />\s*(\S+\.json)/.exec(template);
  assert.ok(scriptWrite, 'expected the script to redirect wos lint output to a report file');
  const artifactsBlock = /artifacts:[\s\S]*?(?=\n\S|$)/.exec(template);
  assert.ok(artifactsBlock, 'expected an artifacts: block');
  assert.ok(
    artifactsBlock![0].includes(scriptWrite![1]!),
    `expected artifacts: to list ${scriptWrite![1]}, the same file the script writes`,
  );
});

test('the job exits with the underlying wos lint exit code, not the redirect wrapper', () => {
  const template = readTemplate();
  // `wos lint ... > file.json` followed by `exit $STATUS` (captured right
  // after the redirect) is how the script must propagate 0/1/2 -- a bare
  // `| tee file.json` would make the job's exit code that of `tee`, always
  // 0, silently turning the gate off.
  assert.doesNotMatch(template, /\|\s*tee\b/, 'expected no `| tee`, which masks the lint exit code');
  assert.match(template, /STATUS=\$\?/, 'expected the script to capture $? right after running wos lint');
  assert.match(template, /exit \$STATUS/, 'expected the script to exit with the captured status');
});

test('the extracted script is syntactically valid shell', () => {
  const template = readTemplate();
  const scriptLines = template
    .split('\n')
    .filter((line) => /^\s{4,}(if|then|else|fi|BASELINE_FLAG|npx|STATUS|cat|exit|\$)/.test(line))
    .map((line) => line.trimStart());
  assert.ok(scriptLines.length > 0, 'expected to extract at least one script line from the template');
  const script = scriptLines.join('\n');
  // -n checks syntax without executing.
  execFileSync('sh', ['-n', '-c', script]);
});

test('README.md documents the include snippet at the CI template path', () => {
  const readme = readFileSync(README_PATH, 'utf8');
  assert.match(readme, /include:/, 'expected an `include:` example in README.md');
  assert.match(
    readme,
    /ci\/gitlab-wos-lint\.yml/,
    'expected README.md to reference the CI template by its actual path',
  );
});
