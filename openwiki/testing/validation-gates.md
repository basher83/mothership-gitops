---
type: validation guide
title: Validation gates and operational proof boundaries
description: Explains Fast Gate workflow lint and Helm download, render, and schema checks, and distinguishes offline reviewer tests and wiki maintenance from live acceptance evidence.
tags: [testing, validation, gitops, helm, documentation]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-01919c715ed1079b64501582
    resource: repo://.github/arbitre.yaml
  - id: openwiki-source-38d785df9609503a781f5a1a
    resource: repo://.github/workflows/eval-check.yml
  - id: openwiki-source-3317c37c8efcc638f3359745
    resource: repo://.github/workflows/fast-gate.yml
  - id: openwiki-source-84f5c24d0ac40db4ba785af6
    resource: repo://.github/workflows/major-review.yml
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-4d1645cb6317345817452838
    resource: repo://.pre-commit-config.yaml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-2c27f199195c739deb177b51
    resource: repo://apps/radar/application.yaml
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-a6b37dd33dd7684e105183b7
    resource: repo://docs/backup-storage.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-3446fe26d42f02320aed32dd
    resource: repo://major-review/.npmrc
  - id: openwiki-source-a1ae0b545b15facf813e1186
    resource: repo://major-review/package-lock.json
  - id: openwiki-source-d4ac1500401a909004e7d206
    resource: repo://major-review/package.json
  - id: openwiki-source-834565b1458868597c1e31a0
    resource: repo://major-review/README.md
  - id: openwiki-source-dc5651e62cf04ac896b11059
    resource: repo://major-review/scripts/build-fixtures.sh
  - id: openwiki-source-358782672e46a7f752104eb8
    resource: repo://major-review/src/reviewer/cli.ts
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
  - id: openwiki-source-5fceb0da89de63f348b7b6fb
    resource: repo://scripts/validate-gitops.test.sh
  - id: openwiki-source-b4432958d311f87ee678cc22
    resource: repo://specs/oauth-proxy-boundary-remediation.md
  - id: openwiki-source-589c4b9f6c1d98a51110564e
    resource: repo://specs/radar-in-cluster.md
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Validation gates and operational proof boundaries

A green **Fast Gate** means repository hygiene, workflow lint, live chart retrieval and local Helm render/schema checks, and offline renderer regression tests passed. It is not a deployment, a check of the reviewer, or proof that the deployed system enforces its access boundaries. Keep these validation layers distinct:

| Layer | What exists | What it establishes |
|---|---|---|
| Executable repository checks | Pre-commit, Arbitre/ShellCheck, Helm/kubeconform, and offline renderer tests, composed by Mise and CI | File hygiene, configuration schemas, workflow lint, exact chart revisions, render validation where schemas exist, and download/render failure handling under stubs |
| Wiki maintenance | Scheduled or manual reusable-workflow call | A documentation refresh path, not evidence of code correctness or live acceptance |
| Reviewer implementation checks | Eval Check: TypeScript typecheck and offline tests | Deterministic reviewer/eval contracts and fixture consistency, without model or cluster calls |
| Model-backed reviewer evaluation | Local, on-demand Major Review eval | Reviewer behavior on recorded cases, not the live workflow's collection or merge action |
| Focused acceptance contracts | Render inspection, server-side checks, and live tests in deployment specifications | Application-specific security, integration, and persistence behavior, when actually executed and recorded |
| Proposed deterministic assertions | OAuth proxy boundary remediation design | Future checks, not current gate coverage or deployed controls |

## Choose the narrowest useful check

Start with the smallest check that establishes the changed behavior; run broader gates when their inputs or integration boundaries change. Preserve complete failure output rather than hiding an unrelated chart-download failure.

| Change | Focused starting point | Remaining evidence |
|---|---|---|
| Whitespace or YAML | Applicable pre-commit hooks on changed files, such as `pre-commit run --files <paths>` | Hygiene/schema success is not execution of a workflow's shell or GitHub API lifecycle |
| GitHub Actions workflow or shell step | `mise run lint:workflows` plus applicable schema checks | Static lint does not execute the workflow or verify external services |
| `renovate.json` only | `mise run validate:renovate` | Inspect policy matching separately; schema validity is not a chart deployment test |
| Chart revision, Helm values, or release name | `mise run validate:gitops`; export fresh renders with `RENDER_DIR` when inspection is needed | Inspect resource changes and application-specific acceptance evidence; the script renders all supported charts |
| Renderer download or failure handling | `mise run test:validate-gitops` | Stubbed regressions do not replace real chart retrieval and schema checks |
| Local manifests or external Git/Kustomize configuration | Applicable file checks and the focused acceptance checks for that source | The Helm validator does not build external Kustomize sources or prove their runtime behavior |
| Reviewer code, fixture contracts, or rubric/schema wiring | `mise run eval:check` | For model interpretation changes, also run selected model-backed cases; for collector/CLI/workflow changes, separately verify those integration paths |
| Reviewer prompts, rubric behavior, or model behavior | `mise run eval:major-review` with focused cases after offline checks | Recorded cases do not establish live workflow collection, deduplication, or merge safety |
| Recorded chart fixtures | `cd major-review && npm run fixtures`, then offline checks | Regeneration needs chart access and renders from committed `HEAD`, not uncommitted edits |
| Generated wiki content | Correct source code/docs, then use OpenWiki Update and inspect the run outcome and any resulting PR | Do not use hand-edits of generated files as the maintenance workflow; pre-commit deliberately excludes them |
| Full fast-gate parity | `mise run ci` | Does not include reviewer tests, model evaluation, or live acceptance tests |

See [Quickstart](../quickstart.md) for repository setup and [Application changes](../workflows/application-changes.md#4-validate-document-and-merge) for promotion context.

## Fast Gate: local tasks, lint, and CI status

[`mise.toml`](../../mise.toml) requires Mise `2026.12.11` or newer and pins Arbitre `3.1.0`, Helm `4.3.3`, kubeconform `0.8.0`, pre-commit `4.7.0`, ripgrep `16.0.0`, ShellCheck `0.11.0`, and yq `4.55.1`. From the repository, use:

```sh
mise install
mise run hygiene
mise run lint:workflows
mise run validate:renovate
mise run validate:gitops
mise run test:validate-gitops
mise run ci
```

- `hygiene` runs `pre-commit run --all-files --show-diff-on-failure`.
- `validate:renovate` runs only the `check-renovate` hook across all files; it is useful for configuration edits, not a replacement for the full gate.
- `validate:gitops` runs `bash scripts/validate-gitops.sh`.
- `lint:workflows` runs Arbitre on GitHub Actions workflows and their shell steps.
- `test:validate-gitops` runs `bash scripts/validate-gitops.test.sh`, the offline renderer regression suite.
- `ci` depends on all four tasks—`hygiene`, `lint:workflows`, `validate:gitops`, and `test:validate-gitops`—then prints `Fast gate passed`. The dependency list does not impose a serial hygiene-then-render sequence or a fixed job limit.

The [pre-commit configuration](../../.pre-commit-config.yaml) checks trailing whitespace, end-of-file newlines, merge-conflict markers, added files over 1024 KB, YAML parsing with multiple documents allowed, and private-key detection. It also runs relaxed yamllint and schema checks for Renovate and GitHub workflows. All hooks exclude generated `openwiki/` via the top-level `^openwiki/` exclusion. Only `trailing-whitespace` and `end-of-file-fixer` additionally exclude `.github/workflows/openwiki-update.yml` (the anchored `^\.github/workflows/openwiki-update\.yml$` pattern); the other applicable hooks still check that workflow. These are concrete hygiene and configuration checks, not application behavior tests.

[`lint:workflows`](../../mise.toml#L16-L18) uses the [Arbitre `correctness` profile](../../.github/arbitre.yaml) and ShellCheck for workflow shell steps. `missing-version-comment: error` requires a comment on SHA-pinned action references: Arbitre uses a version comment such as `# v7.0.1` to check action inputs. A branch comment such as `# main` passes the comment rule but does **not** enable input validation. In either case, GitHub runs the pinned SHA, not the comment.

For lint or tool-install failures, follow [Workflow Lint Blocks Every PR](../../docs/troubleshooting.md#workflow-lint-blocks-every-pr). Fix valid findings. For a false positive, put `# arbitre ignore=<rule-id>` above the relevant YAML line and record the reason. For a finding inside a shell script, put the directive above the **`run:` key**, not inside the script; use the specific ShellCheck code (for example `# arbitre ignore=SC2086`). The runbook escalates from a narrow suppression to disabling a faulty rule, restoring the last working Arbitre pin, or reverting the merge of PR #203 in a PR to restore `actionlint`. A broken Arbitre install can also stop Major Review because it installs the same Mise tools.

### CI and Renovate's status dependency

The [Fast Gate workflow](../../.github/workflows/fast-gate.yml) runs on pull requests and pushes to `main` and `renovate/**`. It has read-only repository contents permission, uses `ubuntu-latest`, and has a ten-minute timeout. It checks out the repository with SHA-pinned `actions/checkout` v7.0.1, installs the Mise tools through SHA-pinned `jdx/mise-action` v5.7.0 with Mise `2026.12.16` and caching, then runs `mise run ci`. A newer run cancels an in-progress run with the same workflow/ref concurrency group.

The Renovate branch-push trigger is intentional: the inherited `prCreation: not-pending` policy needs a repository-owned result **before** Renovate creates a PR. Renovate automerge depends on this repository's status checks; validating `renovate.json` alone does not validate a proposed chart deployment. The [architecture explanation](../../docs/architecture.md) records this relationship; the external inherited presets are not reproduced in this repository.

[`renovate.json`](../../renovate.json) discovers ArgoCD dependencies under `apps/` using a `.ya?ml` pattern and applies `rangeStrategy: pin`. Chart patches generally allow automerge, but Radar explicitly disables it at every level, as do `longhorn`, `external-secrets`, and `argo-cd`. This distinction matters: a passing render does not replace the rendered RBAC, MCP-surface, and storage review required for a Radar upgrade.

## Eval Check, model evaluation, and merge authority

[Eval Check](../../.github/workflows/eval-check.yml) is a separate **pull-request-only, path-filtered** workflow. It runs when a PR touches `major-review/**`, `.github/major-review.md`, `.github/workflows/major-review.yml`, or `.github/workflows/eval-check.yml`. Its ten-minute `ubuntu-latest` job has read-only contents permission and cancels superseded runs for the same ref. It sets up **Node 26** with npm caching, runs `npm ci` in `major-review`, then `npm run check`. In [package.json](../../major-review/package.json), `check` runs `tsc --noEmit` followed by the Node test runner over `test/*.test.ts`.

Locally, `mise run eval:check` installs the package dependencies and runs the same check. The package requires **Node `>=22.15`**; Mise does not install Node for these tasks, while Eval Check explicitly uses Node 26. Eval Check's checkout v7.0.1 and setup-node v7.2.0 actions are SHA-pinned. Use `npm ci` with the committed lockfile and package-local [`.npmrc`](../../major-review/.npmrc), which enables `legacy-peer-deps` for the documented Phoenix/Agent SDK peer-version conflict. This check is **not a dependency of `mise run ci`**. The [offline tests](../../major-review/test/offline.test.ts) make no model, gateway, Helm, or Phoenix calls. They check fail-closed merge decisions, rubric/schema agreement and read-only tool declarations, scoring and tool-result accounting, fixture expectations, workspace isolation, prompt data fencing, and tracing-hook registration/tallies. These are deterministic implementation checks; they do not show that a model follows the rubric, that an upstream repository is reachable, or that tracing reached Phoenix.

`mise run eval:major-review` is the separate, usage-spending model-backed eval. It runs the same reviewer on fixture-built contexts with live upstream-note fetching. It does not exercise the live Git/Helm/GitHub context collector, CLI, or workflow shell that comments, labels, waits for required checks, and merges. For prerequisites, case selection, scoring, fixture regeneration, and tracing evidence, see [Major Review evaluation](major-review-evaluation.md).

The [Major Review workflow](../../.github/workflows/major-review.yml), not Eval Check or the local eval, holds merge authority. It triggers only on `pull_request` events of type `labeled`, and its job requires PR author `renovate[bot]` and the added label `major-review`; remove and re-add that label to request another review. It renders base/head, invokes the reviewer, and acts on its result. A merge requires a `safe` review with all four checks clear, a posted review comment, passing required checks, no conflicting base-branch change to the reviewed Application, and a head-matched squash merge. Missing or failed review evidence escalates to a human. See [Major Review](../workflows/major-review.md) for that promotion workflow; none of these configured paths is evidence that a live run succeeded.

### Production label-cycle deduplication is not an offline-test guarantee

The production lifecycle is in [the job concurrency and timeline lookup](../../.github/workflows/major-review.yml#L28-L67) and [the verdict/comment action](../../.github/workflows/major-review.yml#L137-L194), not in the reviewer decision function. Eligible runs serialize per PR with `cancel-in-progress: false`; that queues duplicate label events but does not itself eliminate them. Before checkout, the shell fetches the paginated issue timeline and defines the cycle as the first `major-review` labeled event after the latest removal. It fails if that cycle cannot be found, and skips the remaining review/action steps if a `github-actions[bot]` comment starts with `<!-- major-review cycle=<event id> -->` for that cycle. Removing and re-adding the label starts a new cycle.

In the action step, a nonempty `.comment` from `review/result.json` receives the cycle marker before posting. The fallback comment used when no nonempty result comment exists is unmarked. Thus the implemented skip signal is a posted marked comment, not proof of a merge or a successful model session: the [CLI](../../major-review/src/reviewer/cli.ts#L40-L68) can also write a nonempty escalation comment after a harness failure. A failed comment post does not establish the marker. The [offline suite](../../major-review/test/offline.test.ts) tests reviewer/evaluator contracts, **not** timeline pagination, cycle selection, queued-event ordering, marker posting, or this shell/GitHub integration. Review changes to this lifecycle against the production workflow as well as running offline checks; see [Major Review promotion guards](../workflows/major-review.md#5-promote-only-with-an-audit-trail-and-live-guards).

## Generated-wiki maintenance is a separate workflow

[OpenWiki Update](../../.github/workflows/openwiki-update.yml) runs **weekly on Sunday at 08:00 UTC** (`0 8 * * 0`) or manually through `workflow_dispatch`. It requests `contents: write`, `pull-requests: write`, and `id-token: write`. Its only job calls `basher83/.github/.github/workflows/openwiki-update.yml` at a commit SHA; `# main` is a comment, not a floating ref. The caller sets no `with` inputs and passes `TS_OAUTH_CLIENT_ID`, `TS_AUDIENCE`, and optional `LANGSMITH_API_KEY` (tracing only when populated).

The caller delegates the documentation refresh, PR handling, and failure behavior to the shared workflow. It points to `docs/workflows/openwiki.md` in `basher83/.github` for the contract. This checkout does not establish which tools or model the pinned workflow uses, how it handles partial updates, or which remote steps ran. Inspect the pinned implementation and a completed run before relying on any of those details.

Generated `openwiki/` files are excluded from pre-commit and should be refreshed through this source-driven process, not routinely hand-edited. If the refresh produces a PR, review the prose, links, and Mermaid rendering even when hygiene is green.

This describes configured behavior, not evidence of a completed or healthy automated run. [Agent guidance](../../AGENTS.md) requires checking maintenance configuration and completed runs before relying on automatic updates, and treats source code and tests as authoritative. Generated-wiki refreshes do not replace `mise run ci`, application acceptance tests, or live boundary verification.

## How Helm validation works

The implementation is [`scripts/validate-gitops.sh`](../../scripts/validate-gitops.sh), not an ArgoCD sync or a cluster query. Renders are **cluster-independent**: they use repository inputs and an explicit Kubernetes version, not live discovery. They can still require network access to chart repositories and schema downloads.

```mermaid
flowchart TD
    Files["Sorted apps YAML files"] --> Discover["Select Application with spec.source.chart"]
    Discover --> More{"More selected charts?"}
    More -->|Yes| Pin{"Exact revision?"}
    Pin -->|No| Record["Count rejection and continue"]
    Pin -->|Yes| Inputs{"Supported Helm inputs?"}
    Inputs -->|No| Fail["Fail gate"]
    Inputs -->|Yes| Archive["Fresh archive directory for this chart"]
    Archive --> Route{"HTTP or HTTPS repository?"}
    Route -->|Yes| HttpRef["Use repository URL and chart name"]
    Route -->|No| OciRef["Normalize OCI chart reference"]
    HttpRef --> Pull["Helm pull under shared elapsed download budget"]
    OciRef --> Pull
    Pull -->|Success| Render["Render local archive once"]
    Pull -->|Recognized not found| Fail
    Pull -->|Other failure| Retry{"Attempts and budget left?"}
    Retry -->|Yes| Pause["Wait before retry"]
    Pause --> Pull
    Retry -->|No| Fail
    Render --> Schema["kubeconform strict validation"]
    Schema --> Export{"RENDER_DIR set?"}
    Export -->|Yes| Copy["Copy validated render to export directory"]
    Export -->|No| More
    Copy --> More
    Record --> More
    More -->|No| Totals["Require no rejected pins and at least one render"]
    Render -->|Failure| Fail
    Schema -->|Failure| Fail
    Totals --> Cleanup["EXIT trap removes temporary workspace only"]
    Fail --> Cleanup
```

*The renderer validates each supported chart, optionally exports its manifest, and removes temporary state on exit without removing exports outside that workspace.*

### Discovery and revision invariants

The script enters the Git repository root and sorts files from `rg --files apps -g '*.yaml'`. It fails if there are no such files. yq reads all YAML documents and selects only `kind: Application` with a non-null `spec.source.chart`, preserving the source filename for diagnostics.

This is specifically **single-source chart Application discovery**. It does not traverse external Git repositories, build Kustomize sources, or discover charts in `spec.sources`. Unlike Renovate's file pattern, the script's discovery includes `.yaml`, not `.yml`.

Each selected `targetRevision` must match:

```text
^v?[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$
```

Floating ranges and wildcards are counted and skipped, with a filename/Application/chart/revision diagnostic. Other pinned charts can still be checked, but any rejected revision causes final failure. The script also fails if no exact-pinned chart Application was rendered. Pinning prevents a range from resolving to a different chart between PR validation and deployment; when converting a live range, use the live version to avoid an accidental downgrade.

### Render inputs and precedence

For each accepted chart:

1. Use `spec.source.helm.releaseName`, falling back to `metadata.name`.
2. Read the chart repository, chart name, revision, and destination namespace from the Application.
3. Reject nonempty Helm `valueFiles` or `parameters` immediately. These are unsupported, not silently ignored.
4. Write `valuesObject` to a temporary YAML file, defaulting to `{}`. If inline `helm.values` is nonempty, write it separately and append it as a second `--values` argument. **Inline values therefore override conflicting `valuesObject` entries in this script**; this is the script's merge order, not a claim of full ArgoCD input parity.
5. Pull into a fresh per-chart directory with `helm pull --version` (strip any leading `v` from the revision). For `http://` or `https://` repositories, use `--repo URL chart`. Otherwise construct `oci://<repository>/<chart>`, stripping any existing `oci://` prefix first.
6. Run `helm template` once against the downloaded `.tgz`, with the release name, destination namespace, `--kube-version`, `--include-crds`, and `--skip-tests`. Render and schema failures abort without retry.

Release naming is operationally significant. [Radar's child Application](../../apps/radar/application.yaml) is named `radar-helm` but sets `releaseName: radar`; the Service, PVC, and workload instance labels must remain compatible with the local Ingress and NetworkPolicy contract.

### Schema checking and workspace lifecycle

`KUBERNETES_VERSION` defaults to `1.36.0` and controls both Helm's Kubernetes capability version and kubeconform's schema version. The script uses `set -euo pipefail`; ordinary render or validation failures abort the run.

Each rendered file is passed to:

```sh
kubeconform \
  -cache "${validation_tmp_dir}/schema-cache" \
  -ignore-missing-schemas \
  -kubernetes-version "${kubernetes_version}" \
  -strict \
  -summary \
  "${rendered_file}"
```

**Missing schemas are ignored.** Including CRDs in rendered output does not prove custom-resource semantics or controller behavior. Helm tests are explicitly skipped; the script does not run `helm test`.

A fresh `mktemp` workspace holds rendered manifests, extracted values, the schema cache, and isolated `HELM_CACHE_HOME`, `HELM_CONFIG_HOME`, and `HELM_DATA_HOME`. An `EXIT` trap removes that workspace, including on ordinary failures. Temporary chart caches and unexported renders do not survive cleanup.

**`RENDER_DIR` is the export exception.** After each successful kubeconform invocation, the script creates that directory if needed and copies the render to `${RENDER_DIR}/${app_name}.yaml`. Use an export path outside the temporary workspace; those copies are not removed by the script's cleanup. For example:

```sh
RENDER_DIR=/tmp/render/local mise run validate:gitops
```

Exports are incremental, not an atomic success artifact: already-copied charts remain if a later chart fails or the final unpinned-count check fails. The script does not empty `RENDER_DIR`, so use a fresh destination to avoid stale files. Archive isolation is per chart, but export filenames are keyed only by Application name: if two same-name Applications both validate, the later copy overwrites the earlier one. Copying follows schema validation with missing schemas ignored; it does not strengthen the validation guarantee.

[Major Review](../../.github/workflows/major-review.yml) uses this interface to render the merge-base checkout and reviewed head into `/tmp/render/base` and `/tmp/render/head`, then writes `diff -ru` output to `review/chart.diff`. The [fixture builder](../../major-review/scripts/build-fixtures.sh), exposed as `npm run fixtures`, similarly renders base/head versions from archived HEAD trees, captures `helm show chart` metadata, and writes normalized diffs and metadata into `major-review/fixtures/`. Fixture generation needs chart-repository network access; running the offline tests only reads those recorded fixtures.

### Download failures and offline coverage

Only the pull is retried: at most three attempts, with waits of five and ten seconds between attempts when retrying. Helm does not supply a distinct exit code for missing artifacts; the script checks stderr for a case-insensitive line ending in `not found` or `not found in … repository`. A recognized missing chart or index fails immediately. Other errors, including DNS lookup failures, can retry.

`CHART_DOWNLOAD_BUDGET` defaults to **300 seconds of elapsed script time**, shared across charts and attempts. Each pull runs under `timeout -k 5` with the budget minus Bash `SECONDS`, floored at one second so `timeout` does not interpret zero as unlimited. After a failed, unrecognized pull, the script stops retrying if the budget is exhausted. Earlier work and retry sleeps consume elapsed time; the floor and kill grace mean this is not a hard deadline. The budget does not cap rendering or schema validation, and it is separate from the Fast Gate job's ten-minute limit.

[`scripts/validate-gitops.test.sh`](../../scripts/validate-gitops.test.sh) uses real `rg`, `yq`, and `timeout`, with stubs for Helm, kubeconform, and the retry sleeps. It checks that two same-name Applications render separately with one archive each; that two transient pull failures can recover but three fail the gate before rendering; and that a render failure is not retried. It also checks immediate failure for a missing HTTP chart version, HTTP index, or OCI chart error; retry for an unresolved host; and termination with a budget diagnostic for a hung pull under a two-second budget. These cases test control flow and error recognition, not real repository availability, Helm output, or schema correctness.

This is an all-chart gate, not a changed-chart-only check. An exhausted pull for any selected pinned chart aborts validation, so unrelated branches and `main` can fail identically. For intermittent failures, see [Chart Download Times Out in Fast Gate](../../docs/troubleshooting.md#chart-download-times-out-in-fast-gate) and retry once the host recovers. For a persistent 404 such as Homarr's retired HTTP index, see [Chart Repository Index Returns 404](../../docs/troubleshooting.md#chart-repository-index-returns-404): verify the OCI artifact against the old release digest, use the scheme-less OCI `repoURL`, and update Renovate package-name rules to the registry-qualified name. Do not bypass the failure by weakening exact pins or skipping the affected chart.

## What a passing gate does not prove

The gate does **not** prove CRD semantics, live admission behavior, Argo reconciliation, external Kustomize validity, access-control enforcement, backup enrollment, or runtime health. For backups, inspect the actual Longhorn volume's `recurring-job-group.longhorn.io/*` labels and confirm `status.lastBackupAt` advances after the next scheduled run; a rendered tiered StorageClass or PVC is not enrollment evidence. See [Backup storage](../../docs/backup-storage.md#storageclasses-for-new-volumes). It also does not prove that a syntactically valid RBAC rule is safe, a NetworkPolicy selects the real ingress proxy, or SQLite history survives a replacement pod. Local YAML parsing is not a server-side dry-run; chart rendering is not application installation.

Keep promotion evidence separate from CI status. For reconciliation and manual-sync boundaries, see [Reconciliation](../architecture/reconciliation.md), [Application changes](../workflows/application-changes.md), and [Bootstrap and triage](../operations/bootstrap-and-triage.md).

## Radar: focused checks beyond the gate

The [Radar deployment specification](../../specs/radar-in-cluster.md) supplies acceptance criteria and dated runtime evidence, not an executable unit-test suite. Use it with the [Radar integration guide](../integrations/radar.md).

### Before publication: inspect the render

Review the actual generated resources, not only schema success:

- One Deployment, a ClusterIP Service on `9280`, one PVC, chart-managed RBAC, and no chart Ingress or HTTPRoute.
- One replica, `Recreate`, SQLite arguments, `/data` storage, and the restricted container security context.
- ClusterRole rules matching the **current broad-read policy**, including Secrets, metrics, and pod logs. Reject workload mutation, wildcard writes, exec, port-forward, node mutation, and `nodes/proxy` access. The documented exception is `create` on `selfsubjectaccessreviews`, not general mutation authority.
- NetworkPolicy selectors matching rendered workload labels and observed stable Tailscale proxy labels. Namespace and pod selectors must be in the **same** peer item so they are ANDed.
- ArgoCD's `accounts.radar: apiKey` and Application `get` policy, plus Radar's `secretKeyRef` to `radar-argocd-token/token`, pinned internal HTTP endpoint, and `insecureTls: false`. Never resolve or print the token during validation.

The specification separately requests client-side validation of local resources, server-side dry-run of Applications in the existing `argocd` namespace, changed-file pre-commit checks, and `git diff --check`. It explicitly says not to create the future `radar` namespace imperatively just to dry-run its resources.

### After reconciliation: prove both allowed and denied paths

- **Positive access:** an authorized tailnet client loads `https://radar.tailfb3ea.ts.net/`; MCP initializes, lists tools, and completes a read-only call such as `get_dashboard`.
- **Negative access:** an ordinary nonmatching pod cannot connect to `radar.radar.svc:9280`, while the Tailscale ingress proxy can. UI success alone does not rule out a ClusterIP bypass.
- **Kubernetes authority:** test the actual Radar ServiceAccount. Pod-log, Secret, and metrics reads are allowed by the current policy; Deployment create/patch, Pod delete, exec, port-forward, and `get nodes/proxy` must be denied. A missing metrics API is distinct from an RBAC denial. The dated evidence warns that `kubectl auth can-i --as=...` through the Tailscale API proxy reflected the caller's broader authority. It instead used a short-lived Radar token directly against a port-forwarded API server.
- **Separate Argo authority:** verify the dedicated ArgoCD token can get Applications but cannot sync, update, delete, invoke actions, or override. Kubernetes ServiceAccount restrictions do not establish this token's scope. Confirm ESO readiness, Secret key metadata without the value, integration connectivity, and an `argocd-api` canonical diff rather than annotation-only fallback.
- **Persistence:** verify PVC binding and SQLite diagnostics, then show that pre-replacement timeline events remain after a normal rollout. A Bound PVC alone is insufficient. Do not force an imperative restart solely for this test.

The specification records successful access, deny, RBAC, deep-diff, and cross-restart retention evidence on **2026-08-16**, for the original chart `1.10.0` deployment. Its **2026-12-11 RBAC Revision supersedes the initial Secret and metrics read denials**; do not reuse those denials as current acceptance criteria. The current [Application](../../apps/radar/application.yaml) pins chart `1.23.1` and grants broad cluster-wide reads, including Secret values. With `auth.mode: none`, anyone reaching Radar, including an MCP caller, shares that authority: protecting the ingress and denying ordinary-pod bypass is especially important. `viewNodeRuntime` and `crdGroups.all` remain off because `nodes/proxy` reaches the kubelet API and is not safely read-only.

Dated evidence is not a permanent guarantee for later chart or policy changes. Missing metrics, cost, and traffic backends are documented degradations, not grounds to expand permissions silently; enabling metrics RBAC does not install metrics-server or connect a PromQL backend.

## Proposed checks are not implemented controls

The [OAuth proxy boundary remediation specification](../../specs/oauth-proxy-boundary-remediation.md) is explicitly **planned**. It proposes deterministic assertions rejecting a rendered admin Service and overly broad main-proxy ingress policy. Those assertions are not part of the current Fast Gate.

Source-owned manifests and render tests belong to `tailnet-microservices`; this repository owns the manual ArgoCD promotion gate and deployed boundary evidence. Completion requires positive tailnet main-proxy access, negative ordinary-pod access to both sensitive surfaces, no admin Service or Tailscale admin route, authorized API/RBAC port-forward access, and healthy probes. Live ingress identity, Cilium enforcement, and loopback port-forward compatibility must be verified rather than assumed. Findings remain open until the security owner revalidates the deployed state: neither green CI nor green Argo health closes them.
