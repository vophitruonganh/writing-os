# writing-os

`wos` — a deterministic CLI kernel for UI/UX writing. It indexes a product's i18n corpus, finds
terminology drift, compiles a layered glossary, and lints copy against it. It makes no model
calls, no network calls, and has zero runtime dependencies. See
[`writing-os-build-spec.md`](writing-os-build-spec.md) for the architecture and
[`CLAUDE.md`](CLAUDE.md) for the invariants a test enforces.

## Where to start

- **[`docs/USAGE.md`](docs/USAGE.md)** — how to use it: onboard a product, learn an existing corpus, turn the gate on, write copy through the plugin, and a command reference with real flags. Read section 10 first if you are planning a rollout: it lists what does not work yet.
- **[`docs/GUIDELINES.md`](docs/GUIDELINES.md)** — how a team operates it: who decides what, severity policy, baseline discipline, and what `QUALIFIED` does and does not claim.
- **[`writing-os-build-spec.md`](writing-os-build-spec.md)** — architecture, invariants, and the reasoning behind each decision.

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

A second template, `ci/gitlab-wos-delivery.yml`, re-derives the `wos delivery validate` verdict
independently instead of trusting what an agent reported locally:

```yaml
include:
  - project: "your-group/writing-os"
    ref: main
    file: "/ci/gitlab-wos-delivery.yml"
```

Unlike `wos-lint`, this job only runs on merge requests that touch `writing/delivery/**/*` -- the
one path its script actually reads -- not the broader `locales/**/*`/`writing/**/*` scope
`wos-lint` gates. Most MRs touching i18n have no delivery to verify at all (a translator's typo
fix, a baseline write, a `bindings.jsonc` edit); `wos-lint` already covers those.

The `wos-delivery` job needs three things a fresh CI checkout does not have by default: the run
id, a hash proving the committed manifest was not silently swapped, and the run directory's
evidence. It reads both the run id and the expected manifest hash from a single
`Wos-Run-Id: <id>@<manifestHash>` trailer on the merge request's last commit, and it expects the
finished run to have been committed to
`writing/delivery/<id>/{run,manifest.sha256,brief.json,contract.json}` before the MR was opened
(see the template's own header for why a commit trailer was chosen over a CI/CD variable, why
that one delivery's evidence is committed while `.wos/run/` otherwise stays gitignored, and why
the manifest hash travels in the trailer rather than only inside the committed payload). A merge
request that touches `writing/delivery/**/*` but carries no trailer, names uncommitted evidence,
or whose committed manifest does not hash to the trailer's claim fails the job rather than being
silently skipped, and the job fails the pipeline on any verdict other than `QUALIFIED`.

No kernel command assembles the `writing/delivery/<id>/` tree or prints the trailer line yet --
today this is a manual, documented convention, not automation, so the job cannot pass on any MR
produced by following only the commands this repo ships (see the template's header for what a
future `wos run export` would close).
