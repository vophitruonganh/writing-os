# writing-os

`wos` — a deterministic CLI kernel for UI/UX writing. It indexes a product's i18n corpus, finds
terminology drift, compiles a layered glossary, and lints copy against it. It makes no model
calls, no network calls, and has zero runtime dependencies. See
[`writing-os-build-spec.md`](writing-os-build-spec.md) for the architecture and
[`CLAUDE.md`](CLAUDE.md) for the invariants a test enforces.

## Commands

```bash
make lint && make test
```

Manual smoke against the fixture corpus:

```bash
node src/cli.ts index build --bindings tests/fixtures/corpus/writing/bindings.jsonc --out /tmp/wos.db
node src/cli.ts lint --bindings tests/fixtures/newproduct/writing/bindings.jsonc
```

## CI

Product repos gate merge requests that touch i18n files by including the CI template from this
repo in their own `.gitlab-ci.yml`:

```yaml
include:
  - project: "your-group/writing-os"
    ref: main
    file: "/ci/gitlab-wos-lint.yml"
```

The `wos-lint` job runs only on merge requests whose diff touches `locales/**/*` or
`writing/**/*`, and only fails the pipeline on `error`-severity findings — a corpus with only
`warn` findings still exits 0, since new rules enter at `warn` until calibrated against a real
corpus. The job publishes its JSON envelope as a `wos-lint-report.json` artifact so a reviewer
can read findings without scrolling logs.

Run `wos baseline write --bindings writing/bindings.jsonc --out writing/lint-baseline.json` once
to adopt the gate incrementally on an existing corpus. The job passes `--baseline` automatically
whenever `writing/lint-baseline.json` exists, so the same template serves a clean new product
(no baseline, gate at error immediately) and a brownfield rollout (baseline narrows over time)
without editing the job.
