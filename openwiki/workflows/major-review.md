---
type: guarded-review-workflow
title: "Major Review evidence, decisions, and merge controls"
description: "Trace Renovate chart-major updates through deterministic evidence collection, a constrained model review, a fail-closed gate, and audited merge or human escalation. Includes implementation boundaries, operational entrypoints, and testing limits."
tags: [gitops, renovate, helm, major-review, automation, safety]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-2840a0ee7f2cb10fc28a2016
    resource: repo://.github/major-review.md
  - id: openwiki-source-38d785df9609503a781f5a1a
    resource: repo://.github/workflows/eval-check.yml
  - id: openwiki-source-84f5c24d0ac40db4ba785af6
    resource: repo://.github/workflows/major-review.yml
  - id: openwiki-source-cb5eccfa5885c550d7c54c72
    resource: repo://apps/anthropic-oauth-proxy.yaml
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-a6b37dd33dd7684e105183b7
    resource: repo://docs/backup-storage.md
  - id: openwiki-source-d4ac1500401a909004e7d206
    resource: repo://major-review/package.json
  - id: openwiki-source-834565b1458868597c1e31a0
    resource: repo://major-review/README.md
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
  - id: openwiki-source-72b5d686f860ea86c8592080
    resource: repo://mise.toml
  - id: openwiki-source-cc2828785988d51226a4241e
    resource: repo://renovate.json
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Major Review evidence, decisions, and merge controls

Major Review replaces routine dashboard approval for eligible Renovate Helm chart-major updates. Its design rule is **the harness decides what the model sees; the model decides what it means**. The model cannot merge. A deterministic gate produces a candidate `merge` or `escalate` outcome, and GitHub Actions independently enforces the promotion conditions.

This matters because merging ordinary auto-synced Applications into `main` feeds ArgoCD reconciliation. Major Review is a merge authorization path, not an ArgoCD sync gate: the owning Application's policy still controls deployment. [ArgoCD self-management](../../docs/architecture.md#L109-L117) is also auto-synced: both parent `argocd-ha` and child `argocd-ha-helm` reconcile automatically. Its promotion safeguard is **human merge**, not a separate manual sync; `argo-cd` stays excluded from automatic Major Review promotion because merging can restart ArgoCD itself. A harmless-looking image change can still migrate a database; reverting Git is not a data rollback. See [Reconciliation](../architecture/reconciliation.md), [Application changes](application-changes.md), and [Storage and backups](../operations/storage-and-backups.md) for deployment and recovery boundaries. The review policy lives in the [rubric](../../.github/major-review.md), not in the model's personal configuration.

## Evidence → verdict → promotion

```mermaid
flowchart TD
    Label["Renovate adds major-review label"] --> Eligible{"Bot author and matching label?"}
    Eligible -->|No| Skip["Job skipped"]
    Eligible -->|Yes| Serial["Per-PR job serialization"]
    Serial --> Cycle["Derive label cycle from GitHub timeline"]
    Cycle --> Answered{"Matching bot verdict marker exists?"}
    Answered -->|Yes| Duplicate["Skip review and verdict action"]
    Answered -->|No| Pin["Check out reviewed HEAD_SHA with full history"]
    Cycle -.->|Failure or no active cycle| Missing
    Pin --> Mise["Install tools from the reviewed head's Mise config"]
    Mise --> Render["Run the head validator separately in merge-base and head trees"]
    Render --> Network["Set up Node and tailnet OAuth proxy"]
    Network --> Collect["Collect single-Application Git and Helm context"]
    Collect --> Empty{"Rendered diff empty?"}
    Empty -->|Yes| Harness["Harness escalation without model call"]
    Empty -->|No| Model["Nonce-delimited payload and read-only review"]
    Model --> Gate["Error override and deterministic four-check gate"]
    Harness --> Result["Write review/result.json"]
    Gate --> Result
    Result --> Audit["Attempt PR audit comment"]
    Pin -.->|Checkout failure| Missing["Unmarked missing-result fallback"]
    Mise -.->|Tool setup failure| Missing
    Render -.->|Chart pull or validation failure| Missing
    Network -.->|Setup or review startup failure| Missing
    Collect -.->|Handled failure| Failure["CLI escalation with marked comment"]
    Failure --> Audit
    Missing --> Audit
    Audit --> Candidate{"Merge outcome and comment posted?"}
    Candidate -->|No| Human["needs-human and assign basher83"]
    Candidate -->|Yes| Checks["Wait up to 15 minutes for required checks"]
    Checks --> Guard{"Checks pass and Application unchanged on base?"}
    Guard -->|No| Human
    Guard -->|Yes| Merge["Squash merge matching reviewed HEAD_SHA"]
    Merge -->|Refused or head moved| Human
    Merge -->|Success| Reconcile["Normal GitOps reconciliation"]
```
*The workflow separates evidence assembly, model interpretation, deterministic eligibility, and guarded promotion; failures route toward human handoff rather than model-driven repair.*

The executable orchestration is [major-review.yml](../../.github/workflows/major-review.yml). The job runs on `ubuntu-latest` with a 45-minute timeout and workflow-level write permissions for contents, pull requests, issues, and the OIDC token. After checkout, the Mise action uses Mise `2026.12.16` with caching and provisions the tools declared in the reviewed head's [mise.toml](../../mise.toml#L1-L10), including Helm, kubeconform, ripgrep, and yq. Node 26 is set up separately, after rendering. These are **harness/workflow** capabilities, not tools exposed to the reviewer.

## 1. Trigger only the intended Renovate update

[renovate.json](../../renovate.json) recognizes ArgoCD manifests under `apps/`, pins chart ranges, and adds `major-review` to eligible `major` updates with Renovate's own `automerge: false`. Majors of `longhorn`, `external-secrets`, `argo-cd`, and `radar` instead require Dependency Dashboard approval and are excluded from this labeling rule. See [Application changes: Renovate policy](application-changes.md#3-understand-renovate-before-approving-an-upgrade); this reviewer is not approval for every major. Do not confuse this path with patch automerge or the minor-update groups.

The workflow listens **only** to `pull_request` events of type `labeled`. Its job additionally requires the PR author to be `renovate[bot]` and the event label to be `major-review`. Opening a PR, pushing another commit, or adding an unrelated label does not initiate a review. To review again after fixing a problem, remove and re-add `major-review`.

Concurrency is **job-level**, grouped by PR number, with `cancel-in-progress: false`. The workflow's source comment records the #124 regression: when concurrency was workflow-level, Renovate's near-simultaneous other labels entered the same group, replaced the pending review, and then skipped their own jobs. Keeping the eligibility condition and concurrency at the job boundary avoids that interference. **Serialization is not deduplication:** a second eligible label event can queue behind the first and would otherwise review again (#167). Neither mechanism replaces commit guards.

### Deduplicate answered label cycles before checkout

The first step, `Skip a duplicate label event`, fetches the paginated PR issue timeline through `gh api --paginate --slurp`. It filters `major-review` label additions/removals, finds the last removal, and takes the **first labeled event after that removal** as the current cycle ID (or the first addition if there was no removal). It derives this from the current timeline, not simply the triggering event or head SHA.

Only a `commented` event authored by **`github-actions[bot]`** whose body **starts with** the exact marker `<!-- major-review cycle=<event id> -->` answers that cycle. Human comments, other authors, markers for other cycles, and text containing the marker later in the body do not count. If a matching comment exists, the step outputs `skip=true`: checkout, tool installation, rendering, Node setup, tailnet connection, Review, and `Act on verdict` all skip. An answered cycle is skipped even if the PR head has since changed; remove and re-add the label for a fresh review.

If there is no addition after the last removal, the step exits with an error because the label was removed while the run was queued. A timeline/API failure also fails the step. Ordinary downstream steps require success as well as `steps.dedupe.outputs.skip != 'true'`, so neither failure proceeds to review. The verdict action instead uses `always() && steps.dedupe.outputs.skip != 'true'`; without `skip=true`, it still attempts missing-result escalation. `GH_REPO` is set at job level so `gh` can resolve the repository even without checkout.

The marker records an **answered cycle**, not a safe verdict or a completed merge. A nonempty CLI escalation comment—including a handled harness failure, empty-diff precheck, or model escalation—gets the same marker as a merge candidate. The fallback for a missing result has **no marker**, so re-running such a failed job can review again without a new label cycle. Posting failure likewise leaves no newly posted marker. Conversely, a successfully posted verdict followed by check timeout, changed base, or merge refusal already answers the cycle: remove and re-add `major-review` after fixing the problem rather than expecting a job retry to bypass deduplication.

## 2. Pin the checkout and build the evidence

### Rendering and collection share a merge base

Actions checks out the event's **head SHA**, not GitHub's synthetic merge ref, with full history. It creates a detached worktree at `git merge-base BASE_SHA HEAD_SHA`. Both renders use [the reviewed head's validator](../../scripts/validate-gitops.sh), with a separate invocation in each tree: from `/tmp/base` via `${GITHUB_WORKSPACE}/scripts/validate-gitops.sh`, then from the head checkout via `scripts/validate-gitops.sh`. The script resolves the Git root from its working directory, so each invocation reads that tree's committed manifests. `RENDER_DIR` saves the outputs under `/tmp/render/base` and `/tmp/render/head`; `diff -ru` writes `review/chart.diff`. The shell tolerates the diff command's nonzero status, including the expected status when the renders differ.

The validator renders exact-pinned chart Applications with committed `valuesObject` and inline values, includes CRDs, skips chart tests, and validates with kubeconform. It rejects floating revisions and unsupported Helm `valueFiles` or `parameters`. Chart downloads can retry, but rendering does not: each validator invocation starts its own download budget, defaulting to 300 seconds from script start, and each pull can be attempted up to three times. A Helm error ending in `not found` (including `not found in … repository`) stops retries. An unrecovered chart pull, missing tooling, or render/validation failure can stop the workflow before the CLI writes a result, so the verdict step may have only the unmarked fallback to post. See [Validation gates](../testing/validation-gates.md).

[collect.ts](../../major-review/src/reviewer/collect.ts) independently computes the same merge base. This excludes unrelated base-branch commits from the PR's evidence. It requires:

- Exactly **one changed file under `apps/`** in `merge-base..head`.
- A head manifest with `spec.source.chart`, `repoURL`, and `targetRevision`.
- The same chart and repository URL at base and head, and a nonempty, changed `targetRevision`.

This is a single-chart-bump boundary, not a general multi-Application change reviewer. It does not require the entire repository diff to contain one file, nor prove that the Application changes only one line. Changes within that selected manifest are included in its Git diff for review.

The harness obtains PR number/title/body through `gh`, not through a model tool. It collects the selected Application's complete Git diff, the head Application YAML, the supplied rendered diff, and `docs/backup-storage.md` from the head commit. It calls `helm show chart` at both chart revisions, supporting HTTP Helm repositories and OCI registries, to map **chart versions to `Chart.yaml` `appVersion`**. That mapping is more relevant than trusting Renovate's attached changelog, which can describe the wrong project or application release.

**Displayed range caveat:** collection normalizes its Git comparisons to the merge base, but returns the original supplied `baseSha` and `headSha` in `ReviewContext`. `renderPayload` displays those supplied values as “Commit range.” Do not assume that displayed base is the normalized merge-base SHA when diagnosing a review. The PR text and Helm metadata are gathered at run time; they are not all Git blobs pinned by the displayed SHA pair.

### Bound the payload, not the evidence available to read

[context.ts](../../major-review/src/reviewer/context.ts) puts harness-established facts first, followed by evidence blocks for the PR title/body, Git diff, rendered statistics and diff, both chart metadata documents, the head Application, and backup guidance.

Every block tag contains a fresh random nonce. PR body text is capped at 30,000 characters. Rendered diffs of at most `INLINE_DIFF_LIMIT = 60_000` string characters are inlined whole; larger ones get per-file added/removed counts and the first 150 lines, with an instruction to `Read` the full diff path using offset and limit. Although the payload labels its length as “bytes,” the implementation uses JavaScript string length. A bounded preview is not permission to decide from the preview alone.

`plainVersion` allows only a short plain-version pattern into the trusted application-version fact; unusual `appVersion` text stays in the metadata blocks. The rubric treats blocks, repository files, and fetched pages as data and instructs the model to ignore text that addresses it or demands a verdict. Nonce delimiters, that instruction, metadata filtering, and restricted tools are **implemented injection defenses, not proof of immunity**. They do not establish the truth of upstream claims.

## 3. Constrain interpretation to the four-check rubric

[agent.ts](../../major-review/src/reviewer/agent.ts) uses `.github/major-review.md` as the system prompt and the assembled payload as the user message. Its configuration is:

| Control | Current behavior |
|---|---|
| Model | `REVIEWER_MODEL = "claude-opus-5-5"`, shared with eval; `ReviewerOptions.model` can override for callers |
| Tools | Exactly `Read`, `Grep`, `Glob`, `WebFetch`, `WebSearch` as both `tools` and `allowedTools` |
| Permissions | `permissionMode: "dontAsk"`; no shell, write/edit tools, subagents, or `gh` tool |
| Local configuration | `settingSources: []`: no machine settings or `CLAUDE.md` brief |
| MCP | `strictMcpConfig: true`, empty server map; initialization also rejects a session reporting MCP servers |
| Limits | 40 turns, USD 3 budget, default 20-minute abort timer; callers can set `timeoutMs` |
| Output | JSON schema from `gate.ts`, not a free-form final review message |
| Eval extension | Callers may supply SDK plugin/environment options; workflow does not load the eval tracing plugin |

The intended tool use is repository context and the remainder of a large diff, plus upstream notes, guides, and migration source for every intervening chart/application version. The rubric forbids reacquiring the harness-provided review material. Read-only tools and the absence of shell/`gh` reduce opportunities to substitute a different revision; they are not a filesystem or network sandbox guarantee.

`ToolLedger` records each non-`StructuredOutput` tool use with its target and initially `ok: false`. Only a matching non-error result changes it to success. A failed fetch, or a call whose result never arrives before a cap or timeout, is not counted as successful evidence retrieval. The run records the ledger, denied tools, result subtype, session/model, turns, cost, duration, and any error. This supports diagnosis and eval scoring; ledger success itself is not an additional merge condition in `decide`.

### Structured checks

The schema requires `verdict`, `checks`, and Markdown `summary`, rejects extra properties, and requires four check records. Each record contains `id`, `status` (`clear`, `triggered`, or `unknown`), a finding, and an evidence array. The rubric defines their meaning:

| Check | When it cannot be clear |
|---|---|
| `rendered_diff` | Changes beyond image tags/version labels/annotations unless upstream explains why harmless for this configuration. Resource removal, selectors, storage/mounts, CRDs, wider RBAC, and exposure changes are risky by default. |
| `manual_steps_and_values` | Upstream requires manual work or changes/removes/renames the meaning of a values key this Application sets. |
| `data_migration` | Any persistent schema, on-disk format, or layout migration, **even additive or apparently safe**. A human must arrange the pre-upgrade snapshot. |
| `evidence_complete` | Any of the preceding checks cannot be established, intervening release notes are missing/unloadable, or the diff cannot be read. |

An unestablished check is `unknown`, never `clear`. The summary should start with verdict and application-version change, cite evidence for each check, and describe required human work. CI cannot establish whether a current snapshot exists; [backup-storage.md](../../docs/backup-storage.md) supplies the manual snapshot/restore procedure.

## 4. Decide fail-closed, then serialize the result

There are three distinct decision layers:

1. **Harness precheck:** before starting a model session, a whitespace-empty rendered diff escalates. Under the collector's changed-chart precondition, the harness treats this as a failed render, not evidence that nothing changed. `rendered_diff`, `manual_steps_and_values`, and `data_migration` become `unknown`; `evidence_complete` is `triggered`. This is a conservative policy, not a technical proof that rendering failed: `precheck` itself tests emptiness, not chart-version inequality.
2. **Session error override:** the run defaults to escalation. SDK errors, timeout, or another recorded error force `decide(undefined)` **even if a review arrived before the error**. A retained review object is not necessarily the operative decision.
3. **Deterministic gate:** [gate.ts](../../major-review/src/reviewer/gate.ts) permits a candidate `merge` only for `safe` with each of the four known checks present **exactly once and `clear`**. Missing review, escalation verdict, duplicate/missing check, or any `unknown`/`triggered` status escalates. The verdict alone is insufficient; the gate does not independently verify citation quality.

[cli.ts](../../major-review/src/reviewer/cli.ts) is the workflow entrypoint. It validates required flags and gateway availability, reads the PR, collects context, runs the reviewer, and writes `review/result.json` under the repository checkout. The JSON contains `outcome`, `reason`, `comment`, and, for a completed reviewer invocation, the full `run` detail. The comment uses the review summary when available; a `safe` review overridden to escalation gets an explanatory note.

Handled harness failures become escalation JSON and exit status 0; **process exit success is not authorization to merge**. Startup/argument parsing and output-directory creation occur outside the main catch, and a process killed before writing can still leave no result. Actions therefore has a separate missing-result path.

## 5. Promote only with an audit trail and live guards

The `Act on verdict` step uses `if: always() && steps.dedupe.outputs.skip != 'true'`: it runs after setup/review failure but not after a duplicate-cycle skip. It extracts the outcome and comment separately. When `jq` leaves the extracted comment file with no bytes, as with a missing result or an absent or null `comment`, the step posts an unmarked “no verdict” fallback with a run link. If the file contains bytes, the step prepends the cycle marker. Missing/unreadable outcome is not `merge` and therefore escalates. The step attempts the PR comment before considering a merge.

The shell trusts the harness's `outcome`; it does not rerun `decide` or validate the JSON schema. A result with `outcome: "merge"` can reach the remaining merge guards after either kind of comment posts successfully. The CLI uses the review summary as its comment, and the schema allows an empty string. `jq -r` emits a newline for that string, so it still takes the marked path rather than the fallback. The shell requires **a posted comment**, not independently validated evidence-bearing content. Result integrity is a harness responsibility.

A `safe` verdict plus four unique `clear` checks is **necessary but not sufficient** for merge. A candidate `merge` is promoted only if all of these workflow conditions hold, in order:

1. **The audit comment posted successfully.** Comment failure is warned about but must not prevent attempted human handoff. A merge without its posted review is forbidden.
2. **Required checks succeed within a 15-minute wait**, using `gh pr checks --required --watch --fail-fast` under `timeout`.
3. **The base branch has not changed the reviewed Application file.** The workflow fetches the current base ref, recomputes the reviewed merge base, and compares each changed `apps/` file against `FETCH_HEAD`. Fetch/merge-base failure conservatively counts as unsafe. This is file-level protection: even changed values on base could make the eventual merge different from what was reviewed. Unrelated base changes are not blanket rejection criteria.
4. **Squash merge succeeds with `--match-head-commit HEAD_SHA`.** A new PR head cannot silently inherit an old safe verdict. Merge refusal also escalates.

These guards explain why a deterministic `merge` result is not the same thing as a merged PR. The head checkout and merge-base range align render and review; the base-file guard protects the eventual combination with base; the head match prevents stale-head promotion; successful comment posting makes the decision auditable. Together with the concurrency regression documented in source, these are reasons to preserve the boundaries when refactoring, not incidental shell details.

Every non-merge outcome, failed audit post, check timeout/failure, relevant base movement, or refused merge calls the human handoff: create/update the `needs-human` label and add it plus assignee `basher83`. The shell attempts this through GitHub APIs; it cannot guarantee assignment if those APIs fail. Follow-up explanatory comments on check/base/merge failure are best-effort. The workflow does not implement automatic repair or retry by the model.

### Tailnet and credential boundary

Before review, the workflow connects with the Tailscale action using a configured OAuth client identifier, GitHub OIDC audience, and `tag:ci`, and pings the proxy. It directs Anthropic requests through `ANTHROPIC_BASE_URL` and supplies a **non-secret placeholder** in `ANTHROPIC_API_KEY`; the workflow documents that the proxy strips client credentials and injects its own model credential. No real model credential needs to be embedded in this repository.

The repository declares the [proxy Application](../../apps/anthropic-oauth-proxy.yaml), which points at `basher83/tailnet-microservices` and has a manual sync promotion boundary. It does **not** own the proxy implementation; [Workload services](../architecture/workload-services.md#proxy-ownership-and-authorization-planned-remediation-not-deployed-controls) owns the deployment and authorization boundary. Diagnose deployment/network identity separately from model policy; see [Tailscale networking](../integrations/tailscale-networking.md). If tailnet connection fails, normal step ordering skips Review, and the always-run verdict step attempts the missing-result escalation path. It does not fall back to a public model endpoint.

## Changing or diagnosing the reviewer

### Source map by responsibility

| Change or symptom | Entrypoint and boundary |
|---|---|
| Which majors enter automation | [renovate.json](../../renovate.json): exclusions, labels, Renovate automerge policy |
| Trigger, concurrency, authentication, actual promotion | [major-review.yml](../../.github/workflows/major-review.yml): checkout/render, proxy setup, result handling, GitHub API actions |
| What constitutes upgrade risk | [.github/major-review.md](../../.github/major-review.md): keep check IDs aligned with schema and tests |
| Wrong revision, wrong app version, unsupported PR shape | [collect.ts](../../major-review/src/reviewer/collect.ts) and [validate-gitops.sh](../../scripts/validate-gitops.sh): Git/Helm/render boundaries |
| Missing/truncated material or injection defenses | [context.ts](../../major-review/src/reviewer/context.ts): facts, delimiters, limits, preview path |
| Model, tools, limits, session failure or tool success | [agent.ts](../../major-review/src/reviewer/agent.ts): SDK boundary, precheck, ledger, error override |
| Unsafe verdict inconsistency | [gate.ts](../../major-review/src/reviewer/gate.ts): schema and deterministic decision |
| Missing output or unexpected comment | [cli.ts](../../major-review/src/reviewer/cli.ts): flags, credentials check, exception conversion, JSON output |
| Evidence of regressions | [offline.test.ts](../../major-review/test/offline.test.ts), [README](../../major-review/README.md), and [evaluation guide](../testing/major-review-evaluation.md) |

### Operational entrypoints

After checkout, tool installation, rendering, Node setup, and the tailnet connection, the workflow invokes the CLI as follows:

```bash
cd major-review
npm ci
npm run review -- \
  --repo-dir "${GITHUB_WORKSPACE}" \
  --repository "${GITHUB_REPOSITORY}" \
  --pr "${PR}" \
  --base-sha "${BASE_SHA}" \
  --head-sha "${HEAD_SHA}" \
  --rendered-diff review/chart.diff
```

For a local invocation, provide equivalent repository/PR/SHA arguments, an already produced rendered diff, Git/Helm/`gh` access, and a configured model gateway or credential. The default output is `review/result.json`; `--out` changes it relative to the repository directory. Review the JSON's `reason` and `run.error`/`resultSubtype` alongside the PR comment and Actions logs. Do not diagnose solely from `run.review.verdict` or CLI exit status.

For a failed or escalated production review:

1. Verify the PR actually has `needs-human` and assignee `basher83`; a failed GitHub API call can leave the intended handoff incomplete. If the audit comment is missing, use the Actions run to recover the failure context rather than assuming no review was attempted.
2. Repair the failed boundary: rendering for an empty-diff precheck, collection/metadata for harness failure, tailnet/proxy reachability for gateway failure, or the documented risk and recovery plan for a substantive escalation. Do not turn `unknown` into `clear` simply to unblock promotion.
3. For moved head or relevant base changes, collect and render fresh evidence. Request a fresh review by **removing and re-adding `major-review`** after the fix; a push or unrelated label does not trigger it. The new run still must pass every promotion guard.
4. Reconcile human-handoff metadata deliberately. The workflow adds `needs-human` and the assignee on escalation but contains no success-path cleanup of them; their presence alone does not identify the latest review outcome.

Run the no-model gate when changing reviewer code or rubric:

```bash
mise run eval:check
```

Run the live reviewer eval separately when changing interpretation, tools, model, or context policy. Phoenix datasets, experiments, and session tracing belong to this local eval; the production review does **not** load its tracing plugin. See [Major Review evaluation](../testing/major-review-evaluation.md) for setup and trace diagnostics, rather than assuming Phoenix eval traces cover Actions reviews:

```bash
mise run eval:major-review
# Or select a case and repeat it:
cd major-review && npm run eval -- --cases phoenix-13-to-14 --repetitions 3
```

The offline suite tests fail-closed check combinations and duplicates, rubric/schema alignment, the read-only tool list, tool-result accounting, metadata parsing, fixture consistency, empty-diff precheck, payload fencing/filtering, and large-diff preview behavior. `Eval Check` runs typechecking and these offline tests for reviewer, rubric, and relevant workflow changes.

**Coverage limit:** the live fixture eval calls the same `runReviewer`, but supplies fixture-built context instead of exercising Git/Helm/GitHub collection. Its workspace comes from `git archive HEAD`, so commit changes needed in that workspace first. Offline tests cover helpers such as `chartMetadata`, not comprehensive `collectContext`, CLI, tailnet authentication, or Actions shell behavior. Neither fixture success nor offline success demonstrates that timeline deduplication, comment failure, required-check waiting, assignment, or merge guards work end to end. Preserve and separately validate those integration boundaries when changing them; the [evaluation guide](../testing/major-review-evaluation.md) covers model-quality evidence rather than proving workflow promotion safety.
