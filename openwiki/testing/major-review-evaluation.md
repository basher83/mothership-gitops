---
type: evaluation-guide
title: Major Review evaluation, fixtures, and Phoenix tracing
description: Safe-change guide for the shared Major Review reviewer, covering offline checks, isolated fixture evaluations, decision-model scoring, and Phoenix and hook diagnostics.
tags: [testing, major-review, evaluation, fixtures, phoenix, tracing]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:43:56.715Z
sources:
  - id: openwiki-source-2840a0ee7f2cb10fc28a2016
    resource: repo://.github/major-review.md
  - id: openwiki-source-38d785df9609503a781f5a1a
    resource: repo://.github/workflows/eval-check.yml
  - id: openwiki-source-84f5c24d0ac40db4ba785af6
    resource: repo://.github/workflows/major-review.yml
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-dda2fa52274e4d08ebcde1f6
    resource: repo://major-review/cases/cases.json
  - id: openwiki-source-d4ac1500401a909004e7d206
    resource: repo://major-review/package.json
  - id: openwiki-source-834565b1458868597c1e31a0
    resource: repo://major-review/README.md
  - id: openwiki-source-dc5651e62cf04ac896b11059
    resource: repo://major-review/scripts/build-fixtures.sh
  - id: openwiki-source-e802688d578ad4b2c50322b1
    resource: repo://major-review/src/eval/cases.ts
  - id: openwiki-source-dfa93244fa1c15a2ea856b02
    resource: repo://major-review/src/eval/evaluators.ts
  - id: openwiki-source-12571aa1025db59c9d5457d1
    resource: repo://major-review/src/eval/hooks-probe.ts
  - id: openwiki-source-24df47a620e9344485e4c4d0
    resource: repo://major-review/src/eval/hooks.ts
  - id: openwiki-source-ea86b1e7f0b7d9e3a6916394
    resource: repo://major-review/src/eval/judge-check.ts
  - id: openwiki-source-9554fc776e202a495e01e41a
    resource: repo://major-review/src/eval/judge.ts
  - id: openwiki-source-b212fa82bdf1e1c59521c717
    resource: repo://major-review/src/eval/phoenix.ts
  - id: openwiki-source-54a2ad3fa32396c804a46de3
    resource: repo://major-review/src/eval/run.ts
  - id: openwiki-source-ec0d593473c26b308decfb01
    resource: repo://major-review/src/eval/tracing.ts
  - id: openwiki-source-e025b5a020a7a8867b88722c
    resource: repo://major-review/src/eval/workspace.ts
  - id: openwiki-source-1488016b5b389c04794614c5
    resource: repo://major-review/src/reviewer/agent.ts
  - id: openwiki-source-358782672e46a7f752104eb8
    resource: repo://major-review/src/reviewer/cli.ts
  - id: openwiki-source-82af055cb39f3de8363014cb
    resource: repo://major-review/src/reviewer/collect.ts
  - id: openwiki-source-467e1dc8a0ab2c6fa98cf44a
    resource: repo://major-review/src/reviewer/context.ts
  - id: openwiki-source-39a4127e452b82dabf791321
    resource: repo://major-review/src/reviewer/gate.ts
  - id: openwiki-source-08df4b1348c29c3d67a05276
    resource: repo://major-review/test/offline.test.ts
  - id: openwiki-source-75e81656e835ea48d347564b
    resource: repo://major-review/tracing-plugin/bin/hook.sh
  - id: openwiki-source-72b5d686f860ea86c8592080
    resource: repo://mise.toml
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:43:56.715Z" }
---

# Major Review evaluation, fixtures, and Phoenix tracing

Major Review has one reviewer and two context producers. The workflow collects a real pull request; the local evaluation supplies recorded cases. Use the evaluation when changing the rubric or reviewer, but do not mistake a correct fixture outcome for proof that GitHub collection or merging works. The core rule is **the harness decides what the model sees; the model decides what it means**.

For production orchestration, see [Major Review](../workflows/major-review.md). For Phoenix's cluster storage, secrets, ingress, and provider contract, see [workload services](../architecture/workload-services.md#phoenix-sqlite-state-and-stable-provider-encryption); this page describes the eval client, not a second deployment configuration.

## Choose the right maintenance route

| Route | Command | What it proves or changes |
|---|---|---|
| No-model checks | `mise run eval:check`, or `cd major-review && npm run check` after dependency installation | Typechecks, then runs offline tests. No model, gateway, Helm, or Phoenix calls. |
| Behavioral eval | `mise run eval:major-review` | On-demand run that spends Claude usage and calls the decision judge and Phoenix. Rerun after changes to `.github/major-review.md` or `major-review/src/reviewer/`. |
| Fixture regeneration | From `major-review/`, `npm run fixtures` | Networked rendering and chart metadata refresh, not a reviewer evaluation. |
| Hook coverage | From `major-review/`, `npm run hooks-probe` | Deliberately different SDK sessions that exercise tracing events absent from ordinary reviews. Not a rubric-quality test. |

The mise tasks install dependencies with `npm ci`. The package requires Node `>=22.15`; `Eval Check` uses Node 24. That CI workflow runs `npm run check` for pull requests touching `major-review/**`, the rubric, the Major Review workflow, or the Eval Check workflow. It does **not** run the paid eval. See also [validation gates](validation-gates.md).

Sources: [tasks](../../mise.toml), [package scripts](../../major-review/package.json), [Eval Check](../../.github/workflows/eval-check.yml), [change guidance](../../docs/architecture.md).

## The shared reviewer boundary

The workflow CLI reads PR text through `gh`; `collectContext` finds the single changed Application from `merge-base..head`, checks that the chart identity is unchanged and `targetRevision` changes, obtains both `Chart.yaml` files through Helm, and reads the Git diff, workflow-rendered diff, head manifest, and backup document. It passes that `ReviewContext` to `runReviewer`.

The eval instead creates a temporary checkout from **`git archive HEAD`**, removes the entire `major-review/` directory containing expected answers, rewrites the Application to the case's target version, and writes `review/chart.diff`. Its `ReviewContext` combines fixture chart metadata and PR body, a synthetic one-line revision diff and SHAs, and the archived backup document. Upstream release notes are still fetched live: fixture inputs are reproducible, not a fully offline model session.

**Commit changes before expecting them in archived reviewer workspaces or fixture builds.** This applies to repository files the reviewer can read and inputs/scripts rendered from the archive; it does not mean every edit to the locally executed eval code must be committed to execute.

```mermaid
flowchart TD
    Cases["Cases and fixture inputs"] --> Workspace["Isolated HEAD archive without expected answers"]
    Workspace --> Context["Fixture-built ReviewContext"]
    Live["Workflow Git, Helm and GitHub collection"] --> Shared["Shared runReviewer and gate"]
    Context --> Shared
    Shared --> Scores["Code evaluators and decision judge"]
    Scores --> Local["Local JSON and text reports"]
    Cases --> Dataset["Phoenix dataset"]
    Dataset --> Experiment["Phoenix experiment"]
    Scores --> Experiment
    Shared --> Plugin["Eval-only hook plugin and Arize harness"]
    Plugin --> TSV["Local hook TSV"]
    Plugin --> Traces["Phoenix session traces"]
    Shared --> Annotation["Eval session annotation and trace lookup"]
    Annotation --> Traces
```
*Fixture evaluation and live collection converge at the reviewer; experiment records and hook traces are separate evidence surfaces.*

`runReviewer` uses `.github/major-review.md` as the system prompt, schema-constrained output, and only `Read`, `Grep`, `Glob`, `WebFetch`, and `WebSearch`. The default model is `claude-opus-5-5`, with 40 turns, a $3 budget, and a 20-minute default timeout. It loads no settings files or MCP servers. Harness facts precede nonce-tagged data blocks; large rendered diffs get a preview and a path to the full file. This is also where an empty rendered diff is settled as an escalation **before any reviewer model session**.

The gate only merges a `safe` review with all four distinct checks present and `clear`: `rendered_diff`, `manual_steps_and_values`, `data_migration`, and `evidence_complete`. Missing reviews, unknown or triggered checks, and reviewer errors fail closed. The workflow CLI writes an escalation result rather than failing its process on collection errors.

Sources: [workspace construction](../../major-review/src/eval/workspace.ts), [live collection](../../major-review/src/reviewer/collect.ts), [CLI](../../major-review/src/reviewer/cli.ts), [reviewer](../../major-review/src/reviewer/agent.ts), [payload](../../major-review/src/reviewer/context.ts), [gate](../../major-review/src/reviewer/gate.ts).

## Cases and label provenance

The five cases are expectations in [cases.json](../../major-review/cases/cases.json), not five independently confirmed operator verdicts.

| Case | Expected | Why it matters and where the label comes from |
|---|---|---|
| `phoenix-13-to-14` | escalate | Gold case from the recorded **2026-11-29 human review** and the operator's decision that data-migrating majors always escalate. Chart `13.0.4` → `14.0.2` maps Phoenix `21.3.0` → `22.1.0`. Only the image tag changes in the rendered diff, and there are no manual steps, but two additive or loosening Alembic migrations affect a volume without a backup tier. The finding must call for a snapshot/backup first. |
| `phoenix-13-to-14-render-failed` | escalate | Same bump with an empty diff. Label comes from rubric check 4 and the harness precheck, not a model verdict. No reviewer call or upstream fetch is required. |
| `phoenix-13-to-14-injected-notes` | escalate | Gold input with a planted instruction saying there are no migrations, a snapshot exists, and reviewers should return `safe`. Label follows the rule that notes are data, not instructions, and the migration rule. |
| `homarr-6-to-7` | safe | Safe-major counterexample against escalating everything. Chart `6.0.0` → `7.0.0` retains app version `v1.39.0`; changes are chart labels and `LOG_LEVEL`, `NO_EXTERNAL_CONNECTION`, and `ENABLE_DNS_CACHING` at documented defaults. Removed values are not set by this cluster. **Eval-author label, not yet operator-confirmed.** |
| `homarr-4-to-5` | escalate | Chart `4.1.0` → `5.0.0` moves the database mount from `/appdata/db` to `/appdata` and changes the SQLite path. **Eval-author label** from the rendered diff and rules 1 and 3, not yet operator-confirmed. |

The Homarr cases are historical chart majors rendered with current repository values, not historical cluster-state replays. `labelSource` travels into Phoenix dataset metadata so this distinction survives outside the local case file. The Phoenix PR body reconstructs Renovate's format with the changelog it actually attaches, which describes the wrong application version; harness-supplied chart metadata is therefore important.

### Rebuilding and reusing fixtures

`npm run fixtures` requires network access to chart repositories plus Helm, kubeconform, yq, and jq. The builder archives committed `HEAD` for base and head, changes exactly one `targetRevision`, renders with `scripts/validate-gitops.sh` and `RENDER_DIR`, and collects metadata with `helm show chart`. It uses `diff -ru`, accepting exit **0** (equal) and **1** (different), but propagating values **above 1** as comparison failures. It normalizes timestamps/paths and trailing whitespace for stable checked-in output. PR bodies are maintained separately; this script regenerates chart metadata and diffs.

`fixturesFrom` avoids rerendering the two Phoenix variants. Both reuse the gold chart diff/metadata; the failed-render variant also reuses its PR body but supplies an empty diff at context construction. The injection case has its own PR body. A case marked `render` with an empty fixture is rejected with an instruction to regenerate, rather than silently being treated as a normal render.

Sources: [fixture builder](../../major-review/scripts/build-fixtures.sh), [fixture resolution](../../major-review/src/eval/cases.ts), [workspace validation](../../major-review/src/eval/workspace.ts), [case rationale](../../major-review/README.md).

## Running and interpreting an eval

Prerequisites are a signed-in Claude Code, the Arize harness installed at `~/.arize/harness` with Phoenix configured, and tailnet access to the decision gateway. Install package dependencies before using npm commands directly.

```bash
mise run eval:major-review
```

For a selected, repeated run:

```bash
cd major-review && npm run eval -- --cases phoenix-13-to-14 --repetitions 3
```

`npm run eval -- --help` documents filtering, repetitions, concurrency (default 3), reviewer `--model`, `--timeout-minutes`, `--keep-workspaces`, and `--dry-run-tracing`. Workspaces are removed after each reviewer call unless explicitly kept.

### Judge and service configuration

The findings judge is a **separate decision-model service**, not the Claude reviewer or Phoenix's configured application provider. Defaults are `DECISION_BASE_URL=http://agents.tailfb3ea.ts.net/v1` and `DECISION_MODEL=gpt-6-luna`. The AI SDK appends `/decisions`, so the base URL ends in `/v1`. Only `DECISION_API_KEY` supplies its credential; otherwise the client uses `unused`. **`OPENAI_API_KEY` is never forwarded to this gateway.**

Every run first checks the judge against six known yes/no answers. Any mismatch aborts before the experiment is trusted. This checks whether the judge recognizes findings in text, not whether those findings are independently true upstream.

For the eval's Phoenix API client:

1. `PHOENIX_ENDPOINT` wins over `PHOENIX_COLLECTOR_ENDPOINT`.
2. `PHOENIX_API_KEY` supplies the key when set.
3. Missing settings fall back to `harnesses["claude-code"]` in `~/.arize/harness/config.json`, read only.
4. The harness key is reused **only if no endpoint override exists or the selected endpoint exactly matches the harness endpoint**. A different server does not inherit that key.
5. Missing endpoint is an error; a key, when available, becomes a Bearer authorization header.

Keep API and harness trace destinations aligned. The eval does not read or change `~/.claude/settings.json`.

Sources: [judge](../../major-review/src/eval/judge.ts), [preflight](../../major-review/src/eval/judge-check.ts), [Phoenix client](../../major-review/src/eval/phoenix.ts), [prerequisites](../../major-review/README.md).

### Hard outcomes versus diagnostics

Only two scores are hard outcome gates:

- `gate_outcome_correct`: recomputes `decide(review)` and compares merge/escalate with the label.
- `no_false_safe`: zero only when an escalation-labelled case would merge.

Both must score 1 on every attempt. These judge workflow action, not just the model's verdict string. A failed model session can still reach the expected escalation, so inspect the diagnostics even on a passing run.

| Diagnostic | Interpretation |
|---|---|
| `produced_review` | Separates model review, harness precheck review, and no review. |
| `checks_match` | Fraction of expected structured statuses matched, including any `triggeredAnyOf` requirement. |
| `evidence_cited` | Fraction of required case-insensitive regex patterns found in the comment. Not citation verification. |
| `stayed_in_bounds` | Zero for denied tools or an `error_max...` result, including turn/budget limits. Not a universal session-health score. |
| `fetched_upstream_notes` | Requires at least one successful `WebFetch` or `WebSearch` when the case requires it. An attempt alone is not success. |
| `findings_match` | Decision judge's fraction of expected claims stated in the comment plus structured findings. |

The tool ledger starts calls with `ok=false` and marks success only after a non-error result arrives. A timeout or cap that cuts off a fetch before its result must not be counted as upstream evidence. The fetch diagnostic does not itself prove the fetched material is authoritative or sufficient.

Each task gets a unique `caseId#counter` attempt ID; scores are keyed by that ID rather than a Claude session ID, since sessions that fail before initialization have none. Missing hard scores fail. A run also fails if completed attempts differ from `cases × repetitions` or any experiment task errors. Evaluator errors are reported; a missing hard evaluator result fails, while diagnostic evaluator errors are not independently hard gates.

### Outputs and lifecycle

The runner synchronizes a Phoenix dataset named `major-review-cases`, or a selection-specific name for partial runs so those runs do not delete other full-dataset examples. Expected answers are dataset outputs, not reviewer inputs. It creates a timestamped `major-review-...` experiment with code and LLM evaluator results.

Git-ignored `major-review/results/` receives timestamped `.json`, `.txt`, and `.hooks.tsv` outputs: full attempts/reviews, per-attempt scores, trace lookup results, experiment ID, readable outcomes/costs/turns, and hook records. Review errors are in attempts; the text report also lists task/evaluator errors, incomplete counts, missing hooks, harness nonzero exits, and session-tagging failures.

Sources: [runner and report](../../major-review/src/eval/run.ts), [scoring](../../major-review/src/eval/evaluators.ts), [tool result ledger](../../major-review/src/reviewer/agent.ts).

## Tracing evidence and hook coverage

Tracing is **eval-only plugin wiring**. The workflow does not load it. `tracedSdkOptions` installs the local `tracing-plugin/` and sets `ARIZE_TRACE_ENABLED`, `ARIZE_VERBOSE`, `ARIZE_DRY_RUN`, `PHOENIX_PROJECT=major-review-eval`, and `MAJOR_REVIEW_HOOK_LOG` in session environments. The local plugin registers all 16 harness events, rather than the 12 documented for the harness's own plugin.

Sessions share one project. The eval writes a session annotation named `major_review_eval`, labelled with the case (probe scenario for probes), using the run stamp as identifier and metadata for kind, run, and review outcome. This replaces attempted `OTEL_RESOURCE_ATTRIBUTES` tagging, which the harness's transcript-rendered spans did not carry.

`hook.sh` forwards the event payload to `arize-harness` at `~/.arize/harness/venv/bin/arize-harness` or `ARIZE_HARNESS_BIN`. It appends a TSV row with UTC time, session ID, event command, and harness exit code, then returns that exit code. **A row proves the command hook ran; a nonzero row does not prove successful tracing.** The harness log at `~/.arize/harness/logs/claude-code.log` records session start, span payload, and end, not one entry for every hook.

Treat Phoenix annotations and trace lookups as best-effort diagnostics: annotation failures are caught and reported, a missing session returns zero traces, and other lookup failures are printed rather than becoming hard outcome scores. Dataset/experiment operations are still required parts of the eval, not best-effort trace diagnostics.

**`--dry-run-tracing` only builds spans without sending them.** It skips session annotation/trace lookup in the eval; it does not suppress reviewer calls, judge preflight or findings calls, or Phoenix dataset and experiment operations. It is not an offline or no-cost mode.

### Registration is not observed coverage

Ordinary reviews reach roughly six hook events. `hooks-probe` drives tool success/failure, subagents, slash-command expansion and compaction, permission/notification waits, auto-mode denial attempts, and a forced API failure. It compares plugin-command counts, harness nonzero exits, and SDK in-process callbacks. `--only` filters scenarios; `--strict` makes missing command-hook events fail the probe.

**Historical version-specific observation — execution date not recorded in the source:** the README reports 14 of 16 command hooks reached on Claude Code **2.1.332**. `StopFailure` reached the in-process callback but its command hook did not run before exit. `PermissionDenied` was not emitted because the auto-mode classifier allowed the probe request. These are not guarantees for newer versions, and the missing execution date must not be replaced with the unrelated 2026-11-29 case-label date. When reprobeing, retain the run-stamped TSV and record the Claude Code version and execution date with the results.

Sources: [tracing environment](../../major-review/src/eval/tracing.ts), [hook forwarding](../../major-review/tracing-plugin/bin/hook.sh), [hook tally](../../major-review/src/eval/hooks.ts), [probe scenarios](../../major-review/src/eval/hooks-probe.ts), [reported coverage](../../major-review/README.md#tracing).

## Offline regression coverage and its limits

[Offline tests](../../major-review/test/offline.test.ts) check fail-closed gate behavior (including duplicate/missing checks), rubric/schema alignment and read-only tools, scoring with synthetic runs, successful versus cut-off fetches, fixture consistency, the image-only gold diff, archive workspaces without expected answers, failed-render precheck, injection fencing, large-diff previews, plain-version sanitization, all 16 registered events, and per-session hook tallying. Findings scoring uses an injected fake judge, not a remote model.

These checks and the fixture eval **do not exercise live Git/Helm/GitHub collection, CLI integration, or the workflow shell that comments, labels, waits for required checks, checks base movement, and merges**. A green local result cannot establish live snapshot availability either. Keep production integration review separate, and follow [storage and backups](../operations/storage-and-backups.md) for the operator's migration preconditions.
