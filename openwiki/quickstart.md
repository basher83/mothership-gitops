---
type: orientation
title: Quickstart and task routing
description: "Identify ownership, authoritative entrypoints, and safe local checks for the talos-prod-01 platform and the TypeScript Major Review reviewer. Route application, integration, recovery, review automation, evaluation, and generated-wiki tasks to focused guides."
tags: [gitops, orientation, argocd, task-routing]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-38d785df9609503a781f5a1a
    resource: repo://.github/workflows/eval-check.yml
  - id: openwiki-source-3317c37c8efcc638f3359745
    resource: repo://.github/workflows/fast-gate.yml
  - id: openwiki-source-84f5c24d0ac40db4ba785af6
    resource: repo://.github/workflows/major-review.yml
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-cb5eccfa5885c550d7c54c72
    resource: repo://apps/anthropic-oauth-proxy.yaml
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-0c9c49dabff608a7c4bfef1c
    resource: repo://bootstrap/bootstrap.yaml
  - id: openwiki-source-84d4c5fec7272d14cce2d242
    resource: repo://docs/adding-applications.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-84aa6f5274f89a06259b8344
    resource: repo://docs/argocd-cli.md
  - id: openwiki-source-7779a2e438e3bb2b2e5cd22f
    resource: repo://docs/incidents/README.md
  - id: openwiki-source-d4ac1500401a909004e7d206
    resource: repo://major-review/package.json
  - id: openwiki-source-834565b1458868597c1e31a0
    resource: repo://major-review/README.md
  - id: openwiki-source-54a2ad3fa32396c804a46de3
    resource: repo://major-review/src/eval/run.ts
  - id: openwiki-source-e025b5a020a7a8867b88722c
    resource: repo://major-review/src/eval/workspace.ts
  - id: openwiki-source-358782672e46a7f752104eb8
    resource: repo://major-review/src/reviewer/cli.ts
  - id: openwiki-source-08df4b1348c29c3d67a05276
    resource: repo://major-review/test/offline.test.ts
  - id: openwiki-source-72b5d686f860ea86c8592080
    resource: repo://mise.toml
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
  - id: openwiki-source-5fceb0da89de63f348b7b6fb
    resource: repo://scripts/validate-gitops.test.sh
  - id: openwiki-source-b4432958d311f87ee678cc22
    resource: repo://specs/oauth-proxy-boundary-remediation.md
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Quickstart and task routing

Mothership GitOps owns **what runs on `talos-prod-01` after the Omni-managed Talos substrate exists**: ArgoCD reconciliation, applications, ingress, secrets wiring, storage configuration and backups, monitoring, and dashboards.

**Stop at the substrate boundary.** Cluster templates, machine classes, node requirements, SideroLink, and Cilium MTU rationale belong to `../Omni-Scale` ([upstream repository](https://github.com/basher83/Omni-Scale)). Route capacity, taint, or machine-class fixes there; do not compensate with manifest hacks here. See the [repository boundary](../README.md#repo-boundary).

## Authorities and change surfaces

OpenWiki is optional just-in-time context, not required startup reading. Retrieve only what the task needs; if retrieval tools are unavailable, follow this page's links. **Source code and tests are authoritative**; wiki unknowns and review items are verification gaps, not automatic requirements.

| Responsibility | Authoritative entrypoint |
|---|---|
| Working rules | [AGENTS.md](../AGENTS.md) wins over conflicting documents. Put durable operational knowledge in the matching source document under `docs/`. |
| Installation and recovery | [README bootstrap](../README.md#bootstrap) and [recovery](../README.md#recovery) own the commands. CNI, ESO, Longhorn, and Helm-installed ArgoCD come before applying the root Application; the bootstrap manifest alone is insufficient. Follow the current README, not a separate non-HA installation recipe. |
| Declarative cluster platform | [bootstrap/bootstrap.yaml](../bootstrap/bootstrap.yaml) creates `root`, tracking this repository's `main` branch at `apps/`. [apps/root.yaml](../apps/root.yaml) declares wave-ordered platform Applications; standalone Application YAML in `apps/` is discovered without another entry in `root.yaml`. |
| Executable review automation | [major-review/README.md](../major-review/README.md) describes the TypeScript reviewer shared by the Renovate chart-major [workflow](../.github/workflows/major-review.yml) and recorded-case local evaluation. [.github/major-review.md](../.github/major-review.md) is its rubric; [package.json](../major-review/package.json) defines runnable entrypoints. |
| Local toolchain | [mise.toml](../mise.toml) pins validation tools and defines the checks below. The operator `argocd` CLI is installed and upgraded separately through Homebrew; see the [CLI guide](../docs/argocd-cli.md). Major Review requires Node.js `>=22.15`; Major Review and Eval Check CI use Node.js `26`. |

The platform is declarative; the reviewer and evaluation system are executable TypeScript. Their checks are not interchangeable. They share [the GitOps renderer](../scripts/validate-gitops.sh): Major Review runs the reviewed head's script against both the merge-base worktree and the reviewed head, sets a separate `RENDER_DIR` for each, and diffs the results. Renderer changes can affect both platform validation and review evidence.

## Route by task

| Task | Start here |
|---|---|
| Understand sync order, ownership, drift, or deletion | [ArgoCD reconciliation](architecture/reconciliation.md) |
| Add an app, change values, upgrade, or promote | [Application changes](workflows/application-changes.md) |
| Bootstrap, recover, or diagnose a failing app | [Bootstrap and triage](operations/bootstrap-and-triage.md) |
| Determine what local checks and CI actually prove | [Validation gates](testing/validation-gates.md) |
| Change chart-major review, escalation, or merge controls | [Major Review workflow](workflows/major-review.md) |
| Change the reviewer/rubric, cases, scoring, or Phoenix tracing | [Major Review evaluation](testing/major-review-evaluation.md) |
| Refresh generated OpenWiki | [Generated-wiki maintenance](#generated-wiki-maintenance) |
| Wire credentials or diagnose ExternalSecret drift | [Infisical and External Secrets](integrations/secrets.md) |
| Expose a UI or diagnose tailnet/DNS access | [Tailscale networking](integrations/tailscale-networking.md) |
| Change Radar UI, MCP, or ArgoCD diff access | [Radar integration](integrations/radar.md) |
| Change Homarr, Netdata, Phoenix, or the external proxy | [Workload services](architecture/workload-services.md) |
| Change PVCs, backups, storage versions, or restore data | [Storage and backups](operations/storage-and-backups.md) |

For original policy and rationale, use [source architecture](../docs/architecture.md), [ADRs](../docs/adrs/README.md), and [incident reports](../docs/incidents/README.md). Historical snapshots and incident observations are bounded evidence, not proof of current runtime state. The [OAuth proxy boundary remediation spec](../specs/oauth-proxy-boundary-remediation.md) distinguishes source findings, assessment-time live observations, and proposed controls; it does **not** implement remediation. External tailnet policy observations must be rechecked with the policy owner before relying on them as current controls.

## Shortest safe platform path

1. **Inspect before promoting.** Confirm kubeconfig and ArgoCD contexts, then identify the owning parent and nested chart Application. [Core mode](../docs/argocd-cli.md#two-access-modes) uses Kubernetes identity and bypasses ArgoCD API RBAC; server mode authenticates to ArgoCD and follows its accounts and policies.
2. **Preserve deliberate gates.** Automated prune and self-heal are the default. `argocd-ha` auto-syncs the child specification, and `argocd-ha-helm` also auto-syncs the ArgoCD installation. There is no manual self-management sync gate. `anthropic-oauth-proxy` retains its separate cross-repository manual gate. Never enable prune on `longhorn`, `longhorn-helm`, or `coredns-tailscale`.
3. **Use the [application checklist](../docs/adding-applications.md).** Document sync waves, exact-pin chart versions, and verify keys against the chart's actual `values.yaml`. Web UIs require Tailscale Ingress without public exposure. Secrets flow Infisical → ESO → Secret, never committed values; only the ESO bootstrap credential is manual.
4. **Keep Git convergent.** Prefer manifests to live mutations. Break-glass actions must be documented and leave Git convergent; keep one concern per commit and update matching source docs for operational caveats. Run `pre-commit run --files <changed>` before committing, then choose the checks below.
5. **Plan promotion and live verification.** For automatically synced apps, including ArgoCD self-management, merging is promotion. Do not enable automerge for `argo-cd` or merge its PRs without the operator's go-ahead: a merge can restart ArgoCD itself, so a human must be ready to watch the rollout. The external proxy still requires manual promotion. Passing CI is not rollout success.

## Choose the right check

| Command | Scope and limits |
|---|---|
| `mise run hygiene` | Repository-wide pre-commit hygiene and schema checks. |
| `mise run lint:workflows` | Lints GitHub Actions workflows and their shell steps with `arbitre`. |
| `mise run validate:gitops` | Renders exact-pinned Helm Applications and validates the output with `kubeconform`, skipping resources without a schema. |
| `mise run test:validate-gitops` | Tests the renderer's chart-download retry logic offline. |
| `mise run ci` | Runs all four checks above. [Fast Gate](../.github/workflows/fast-gate.yml) runs it on pull requests and pushes to `main` and `renovate/**`. |
| `mise run eval:check` | Installs Major Review dependencies and runs TypeScript typechecking and offline tests via `npm run check`, without model calls. Separate from `ci`; [Eval Check](../.github/workflows/eval-check.yml) runs the same npm checks on PRs touching `major-review/`, the rubric, or the Major Review or Eval Check workflow file. |
| `mise run eval:major-review` | **Spends Claude usage** and requires signed-in Claude Code, the configured Arize/Phoenix harness, and tailnet access to the decision gateway. Follow the [evaluation guide](testing/major-review-evaluation.md); rerun after rubric or shared-reviewer changes. |

**Commit the intended repository context first:** evaluation workspaces use `git archive HEAD` plus fixture contexts, not uncommitted edits. Recorded-case evaluation exercises the shared reviewer, not live Git/Helm/GitHub collection or the workflow shell that comments, labels, waits for checks, and merges. Passing evaluation is not end-to-end workflow verification. The workflow retains merge authority: it requires a merge outcome, a posted audit comment, successful required checks, no intervening base-branch change to the reviewed Application, and a pinned-head merge; other outcomes escalate.

**Verify live separately.** Fast Gate does not prove CRD semantics, admission, ArgoCD reconciliation, or runtime health. After promotion, use [bootstrap and triage](operations/bootstrap-and-triage.md) for access and targeted reconciliation and runtime checks. Keep installation and recovery commands in the README.

## Generated-wiki maintenance

Update authoritative source/docs first; normally use automation rather than hand-editing generated pages unless explicitly asked. The local [OpenWiki Update workflow](../.github/workflows/openwiki-update.yml) runs on manual dispatch or Sundays at 08:00 UTC, not on source pushes. It delegates to a reusable workflow pinned by commit in `basher83/.github`.

For inputs, secrets, dependencies, and failure behavior, see the [upstream workflow contract](https://github.com/basher83/.github/blob/11a5ea233b67fa52f1a738ebbfd62375f336478b/docs/workflows/openwiki.md) referenced by the caller. The local file describes the handoff, not the remote implementation or the outcome of any run. Check configuration and completed runs before relying on automatic refresh.
