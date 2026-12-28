---
type: change-workflow
title: Add, upgrade, and promote applications safely
description: Plan application ownership, dependency waves, exact Helm chart pins, validation, review, and deployment promotion. Distinguish ordinary auto-sync and operator-timed ArgoCD merges from the external OAuth proxy's manual sync, and prepare rollback before deployment.
tags: [gitops, applications, helm, renovate, deployment, rollback]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-2840a0ee7f2cb10fc28a2016
    resource: repo://.github/major-review.md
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
  - id: openwiki-source-cb5eccfa5885c550d7c54c72
    resource: repo://apps/anthropic-oauth-proxy.yaml
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-9c995ad348bebe925b4f6eb6
    resource: repo://apps/homarr/application.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-84d4c5fec7272d14cce2d242
    resource: repo://docs/adding-applications.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-a6b37dd33dd7684e105183b7
    resource: repo://docs/backup-storage.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-834565b1458868597c1e31a0
    resource: repo://major-review/README.md
  - id: openwiki-source-358782672e46a7f752104eb8
    resource: repo://major-review/src/reviewer/cli.ts
  - id: openwiki-source-82af055cb39f3de8363014cb
    resource: repo://major-review/src/reviewer/collect.ts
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

# Add, upgrade, and promote applications safely

A change is not safe merely because its YAML parses. Choose the correct ownership boundary, render the selected chart with the committed values, preserve reconciliation exceptions, and know whether **merge is deployment** or only preparation for manual promotion.

The authoritative implementation checklist is [Adding Applications](../../docs/adding-applications.md). [AGENTS.md](../../AGENTS.md) governs change discipline and wins if a supporting doc conflicts with it. This repository owns ArgoCD-managed workloads and integrations; cluster templates, machine classes, and node-capacity changes belong to `../Omni-Scale`. Do not compensate for substrate limits with manifest hacks. Bootstrap and recovery commands remain in [README.md](../../README.md), not here.

## Change path

```mermaid
flowchart TD
    Plan["Plan dependencies and rollback"] --> Layout{"Local supporting resources?"}
    Layout -->|Yes| Directory["apps/app-name directory and parent in root.yaml"]
    Layout -->|No| Standalone["apps/app-name.yaml points to source"]
    Directory --> Prepare["Wave annotation and root wave comments"]
    Standalone --> Prepare
    Prepare --> Helm{"Helm chart source?"}
    Helm -->|Yes| Pin["Exact-pin chart and verify supported values"]
    Helm -->|No| External["Inspect and render external source separately"]
    Pin --> Validate["Run repository checks and Helm validation"]
    External --> Validate
    Validate --> ReviewPath{"Eligible chart major?"}
    ReviewPath -->|Yes| Review["Major Review model assessment"]
    Review --> Verdict{"Safe, all four checks clear, and merge guards pass?"}
    Verdict -->|Yes| Merge["Merge Git change"]
    Verdict -->|No or failed| Human["Human review and remediation"]
    Human --> Ready["Confirm rollback and any required snapshot"]
    ReviewPath -->|No| Approval["Normal review or Dashboard approval as required"]
    Approval --> Ready
    Ready --> Policy{"Promotion policy"}
    Policy -->|Ordinary auto-sync| Merge
    Merge --> Auto["ArgoCD reconciles workload"]
    Policy -->|ArgoCD self-management| Timing["Operator go-ahead and human-timed merge"]
    Timing --> HA["Parent and child auto-sync ArgoCD itself"]
    Policy -->|External OAuth proxy| ProxyMerge["Upstream merge does not deploy"]
    ProxyMerge --> Proxy["Inspect intended revision and manually sync proxy"]
    Auto --> Observe["Verify live revision and health and application behavior"]
    HA --> Observe
    Proxy --> Observe
```
*Change-to-health flow: render and review precede promotion; ordinary merge and operator-timed ArgoCD merge deploy automatically, while the external proxy requires manual sync.*

Fast Gate supplies static render/schema evidence. Major Review adds a model assessment for eligible majors. Neither replaces live health verification, and documentation maintenance is not a promotion gate.

## 1. Choose layout and order dependencies

**Use a directory when this repo owns supporting resources.** Create `apps/<app-name>/application.yaml` for the Helm Application and values, plus any local Ingress, ExternalSecret, or extra manifests. Add the parent Application to [apps/root.yaml](../../apps/root.yaml), pointing at the directory. Give it an `argocd.argoproj.io/sync-wave` annotation and update the wave comment header in that file.

**Use a standalone Application when there are no local supporting resources.** Create `apps/<app-name>.yaml`. The root Application discovers YAML directly under `apps/`, so no extra Application entry in `root.yaml` is needed. The standalone Application still needs its wave annotation and a wave-comment update. [anthropic-oauth-proxy.yaml](../../apps/anthropic-oauth-proxy.yaml) is the representative external-source case: it pulls `tailnet-microservices` `main`, path `k8s`, through Kustomize rather than maintaining local resource copies.

Order by dependencies, not just by the next unused number. The current outer waves are ESO **2**, Tailscale and ArgoCD ingress **4**, Longhorn **5**, Netdata and Radar **6**, Homarr **7**, proxy **8**, Phoenix **9**, and ArgoCD self-management **99** (**both parent and child auto-sync**). Nested waves also matter: ESO installs its controller and CRDs before stores, and Tailscale orders DNSConfig, operator, and CoreDNS changes. See [reconciliation](../architecture/reconciliation.md) and the authoritative [architecture policy](../../docs/architecture.md).

### Required integration checklist

- **Web UI:** include a Tailscale Ingress, using `ingressClassName: tailscale`. No public UI exposure and no cluster-internal-only UI. If the chart creates an Ingress, disable that chart Ingress and supply the local Tailscale manifest. Verify the disabling key against the selected chart rather than assuming every chart uses the same key. See [Tailscale networking](../integrations/tailscale-networking.md).
- **Secrets:** use Infisical → ESO → Kubernetes Secret; never commit secret values. For a new application path, add secrets under `/<app-name>` in project `mothership-s0-ew`, prod environment, add a ClusterSecretStore in `apps/external-secrets/clustersecretstore.yaml`, and create the local `externalsecret.yaml`. Give the ExternalSecret sync wave `"0"` so it precedes consumers within the application's wave. The only manual secret is the ESO bootstrap credential. See [secrets integration](../integrations/secrets.md).
- **ESO drift:** add the following to the parent Application in `root.yaml`, together with `RespectIgnoreDifferences=true` in `syncOptions`. ESO defaults otherwise cause permanent `OutOfSync`. Wildcard expressions cover future entries; indexed pointers silently miss later keys.

```yaml
ignoreDifferences:
  - group: external-secrets.io
    kind: ExternalSecret
    jqPathExpressions:
      - .spec.data[].remoteRef.conversionStrategy
      - .spec.data[].remoteRef.decodingStrategy
      - .spec.data[].remoteRef.metadataPolicy
```

- **Persistent data:** use Longhorn `ReadWriteOnce` PVCs. Select `longhorn-critical`, `longhorn-important`, or `longhorn-standard` when data needs scheduled backup; the default `longhorn` class has **no automatic backups**. Existing volumes require tier labels on the Longhorn volume, not merely on the PVC. Verify the volume's `recurring-job-group.longhorn.io/*` label and that `status.lastBackupAt` advances after the next scheduled run; selecting a tier alone is not proof of a completed backup. See [storage and backups](../operations/storage-and-backups.md).

## 2. Select an exact chart and inspect its values

For every Helm chart Application, set `spec.source.targetRevision` to an exact version such as `1.2.3`, not `1.*` or another range. This is a **chart version**, not the container image version. Read the selected release's actual `values.yaml` before setting keys. Commit overrides in `spec.source.helm.valuesObject` or inline `spec.source.helm.values`. If both are present, the repository renderer passes inline `values` last; inspect the render rather than assuming it matches ArgoCD's precedence. The gate rejects nonempty `valueFiles` and `parameters`. Known value-key traps belong in [troubleshooting](../../docs/troubleshooting.md).

When converting an existing range, first compare the desired revision, Application deployment history, and live chart version. Pin to the live version to make range removal behavior-neutral; choose a different version only as an explicit upgrade plan. A stale lower pin can request a downgrade: the documented Longhorn incident involved a live `1.12.1` release later being reconciled toward `1.12.0`. Follow the [Longhorn downgrade diagnosis](../../docs/troubleshooting.md#longhorn-helm-sync-attempts-a-downgrade), not a forced downgrade.

Ranges are unsafe because rendering can resolve a different chart from the one ArgoCD later deploys, and ArgoCD can upgrade without a version-bump PR. `mise run validate:gitops` rejects floating chart revisions. Renovate's `rangeStrategy: pin` is a repair backstop, not permission to introduce ranges.

### Repair an HTTP chart repository by moving to OCI

A failed upstream `index.yaml` can break **every** Fast Gate run, not only that chart's upgrade PR, because validation renders all pinned charts. Homarr's HTTP index returned 404; its current Application uses GHCR instead. Follow [the repository-index diagnosis](../../docs/troubleshooting.md#chart-repository-index-returns-404) and treat this as a cross-file source migration:

1. Confirm upstream publishes the intended chart/version to OCI and compare the release `.tgz` digest with the old artifact. Homarr's source comment records that the migration's `8.44.0` artifact was byte-identical; do not infer equivalence from matching names alone.
2. Change the Application's `spec.source.repoURL` to the scheme-less registry path, keeping the exact revision unchanged when the intent is only transport repair. ArgoCD uses OCI for this form; the validator constructs `oci://<repoURL>/<chart>`. The **current** [Homarr Application](../../apps/homarr/application.yaml) illustrates the source form below; `8.46.0` is its current pin, not the historical migration version.

   ```yaml
   source:
     repoURL: ghcr.io/homarr-labs/charts
     chart: homarr
     targetRevision: 8.46.0
   ```

3. Update matching `renovate.json` `matchPackageNames` in the same change. Homarr's dependency is now **`ghcr.io/homarr-labs/charts/homarr`**, not bare `homarr`; missing this would lose its separate minor automerge group and three-day age rule.
4. Verify actual chart values and rendered resources, then run changed-file pre-commit and the repository gate below.

Do not expect Major Review to approve this migration automatically. Its collector requires exactly one changed file under `apps/`, a changed `targetRevision`, and unchanged `chart` and `repoURL`. A repository or chart identity change is explicitly rejected as **not a single chart bump**, even if combined with a version bump. Review the transport repair deliberately; use the ordinary major-bump path only for subsequent eligible version changes.

## 3. Understand Renovate before approving an upgrade

[renovate.json](../../renovate.json) extends shared base and Kubernetes presets, then applies local rules for the `argocd` manager over `apps/` YAML. Read these rules cumulatively: **later matching rules override conflicting earlier settings**. In particular, the broad patch-automerge rule does not override the later review-only exceptions.

| Charts | Patch | Minor | Major |
|---|---|---|---|
| Homarr (`ghcr.io/homarr-labs/charts/homarr`), `netdata`, `tailscale-operator` | Automerge after 3-day release age | Separate automerge group, 3-day release age | Major Review |
| `phoenix` | Automerge | Monday review group | Major Review |
| `radar` | Review | Monday review group | Dependency Dashboard approval |
| `longhorn`, `external-secrets`, `argo-cd` | Review | Monday review group | Dependency Dashboard approval |

The general minor group is `ArgoCD Charts (Minor)`, scheduled `before 5am on Monday`. The later rule for Homarr, Netdata, and Tailscale Operator overrides **both** the group name with `ArgoCD Charts (Minor, automerge)` **and** the schedule with `["at any time"]`, and enables automerge. They do **not** retain the Monday window. A subsequent package-specific rule adds `minimumReleaseAge: "3 days"` without restricting update types, so removing the weekly window does not remove the age buffer. Separating the groups matters because a grouped PR only automerges when every update in it is automergeable; reviewed minors must not block the automerge subset.

The architecture doc records why the explicit schedule override matters: with inherited `prCreation: not-pending`, a branch created during the Monday window could finish checks after the window closes, wait a week for a PR, and occupy one of three Renovate branch slots. Treat that as documented policy context, not evidence of other uninspected shared-preset settings.

**Lock-file maintenance has its own PR-creation override:** `lockFileMaintenance.prCreation: immediate`. Its documented weekly window ends before 4am Monday; opening the PR immediately inside that window avoids the same week-long “Awaiting Schedule” branch-slot trap. This does not change chart automerge exceptions or deployment policy.

Radar disables Renovate automerge at every level because upgrades couple its UI, MCP surface, ClusterRole, and SQLite behavior. The final storage/secrets/ArgoCD review exception also disables automerge at every level. Storage and secrets are transitive dependencies; for ArgoCD, merge restarts the controller itself, so **operator go-ahead and human merge timing are required**. Their majors, plus Radar majors, retain Dependency Dashboard approval. Dashboard approval permits the update PR; it is not deployment approval and does not itself sync an Application. Shared presets can contribute other defaults; the local file is not a complete copy of inherited policy.

### Eligible majors: review before merge, not a new deployment gate

The major rule matches ArgoCD chart dependencies **except** `longhorn`, `external-secrets`, `argo-cd`, and `radar`. It adds `major-review` and sets Renovate `automerge: false`. The separate [Major Review workflow](../../.github/workflows/major-review.yml), not Renovate's automerge, can merge these PRs after review. This is the path for Homarr, Netdata, Tailscale Operator, and Phoenix majors; it replaces their former Dashboard checkbox.

The workflow runs when `major-review` is added to a Renovate-authored PR. It renders the merge base and the PR head with committed values, gathers chart metadata and the commit-range evidence, and has a model assess rendered changes, manual steps and values compatibility, persistent-data migrations, and evidence completeness. Only a `safe` verdict with each check present exactly once and `clear` is merge-eligible: `rendered_diff`, `manual_steps_and_values`, `data_migration`, and `evidence_complete`. Persistent-data migrations **always escalate**, including apparently additive migrations: CI cannot verify a pre-upgrade snapshot or completed backup.

A merge also requires the review comment to be posted, required checks to pass, the reviewed head to remain unchanged, and no intervening base-branch change to the same Application file. Risk, incomplete evidence, failed renders or review runs, failed tailnet connectivity, and failed merge guards hand off to `needs-human` and the operator. Remove and re-add `major-review` to rerun. Duplicate label events within the same label cycle are skipped once that cycle has a verdict comment; a failed run's no-verdict escalation does not suppress a retry. For auto-synced Applications, a successful review-driven merge still **deploys**; it does not introduce a manual ArgoCD gate or replace runtime verification. `argo-cd` remains excluded from Major Review merging and requires operator-approved human timing, not a separate child sync.

See [Major Review execution and escalation](major-review.md) for detailed operation. Changes to `.github/major-review.md` or `major-review/src/reviewer/` require rerunning `mise run eval:major-review`; `mise run eval:check` supplies offline typechecking and tests. The offline tests cover missing, duplicate, unknown, and triggered checks in the merge decision. The fixture-based eval does not exercise the live collector, CLI, or workflow shell handoff and merge steps. Follow [Major Review evaluation](../testing/major-review-evaluation.md) for fixtures, cases, and evaluation maintenance rather than treating the live review workflow as an eval.

## 4. Validate, document, and merge

Before committing, run the required changed-file checks:

```bash
pre-commit run --files <changed>
```

For a chart-only render and schema check, run `mise run validate:gitops`. Before relying on the PR gate, run its full local equivalent:

```bash
mise run ci
```

`validate:gitops` finds chart-backed Applications under `apps/`. It downloads each pinned release, templates it with the Application's release name and destination namespace, and runs strict kubeconform with missing schemas ignored. **This does not prove custom-resource semantics, admission behavior, ArgoCD reconciliation, or live health.** It also does not render the proxy's external Kustomize source; inspect and render that source separately before manual promotion.

`mise run ci` runs `hygiene` (all-file pre-commit, including YAML and Renovate/GitHub Actions schema checks), `lint:workflows`, `validate:gitops`, and `test:validate-gitops`. [Fast Gate](../../.github/workflows/fast-gate.yml) installs the Mise tools and runs that task on pull requests and pushes to `main` and `renovate/**`. The branch check gives Renovate a result before PR creation under the inherited `prCreation: not-pending` policy. See [Validation Gates](../testing/validation-gates.md) for lint, retry, and tool details.

Keep one concern per commit and use an app-scoped conventional commit. Describe the actual parent or child Application changed, not a broader safety property the diff does not implement. If the change introduces a caveat, value-key trap, or new sync-policy exception, update the matching authoritative doc **in the same commit**: architecture for policy, adding-applications for patterns, troubleshooting for failures, or backup-storage for persistence. Do not hide durable operational knowledge only in a commit message or duplicate bootstrap commands.

### Documentation maintenance is separate

Put durable knowledge in the relevant source docs, not directly in the generated `openwiki/` evidence index. The local [OpenWiki Update caller](../../.github/workflows/openwiki-update.yml) supports manual dispatch and a weekly schedule, and delegates the refresh to a pinned reusable workflow in `basher83/.github`. Consult the shared [OpenWiki workflow contract](https://github.com/basher83/.github/blob/11a5ea233b67fa52f1a738ebbfd62375f336478b/docs/workflows/openwiki.md) and check completed runs before assuming a refresh happened. This is documentation maintenance, **not deployment promotion**.

## 5. Promote deliberately and prepare rollback first

For normal automated Applications, merge is the promotion step: ArgoCD reconciles the change with prune and self-heal, normally using server-side apply. Do not merge first and plan the data rollback later.

Preserve these boundaries at the correct layer:

- **ArgoCD self-management:** `argocd-ha` auto-syncs the nested Application spec, and **[`argocd-ha-helm`](../../apps/argocd/ha-upgrade.yaml) also auto-syncs with prune and self-heal**. Merging an `argo-cd` version or values change therefore deploys ArgoCD itself. There is no routine post-merge manual child gate or diff-before-sync pause. Do not enable `argo-cd` automerge or merge without operator go-ahead; a human must merge when they can watch the rollout. The child has five retry attempts with exponential backoff for transient self-replacement failures, rather than relying on another commit to trigger recovery. Before a risky merge, follow the state-export and rollback preparation in [ArgoCD recovery](../../docs/troubleshooting.md#argocd-broken-after-an-argocd-ha-helm-sync). A broken controller cannot sync itself back: do not assume Git revert alone is sufficient when it cannot run. See also [bootstrap and triage](../operations/bootstrap-and-triage.md).
- **Cross-repository proxy:** [`anthropic-oauth-proxy`](../../apps/anthropic-oauth-proxy.yaml) tracks another repo's `main`, but has no automated sync. An upstream merge changes desired source, not the live deployment. Its documented upstream CI does not gate manifest validity, so inspect the intended source and rendered manifests before manually syncing. Preserve that promotion gate rather than enabling auto-sync for convenience.
- **Deletion-sensitive resources:** keep `prune: false` on both `longhorn` and `longhorn-helm`, and on `coredns-tailscale`. Parent and child flags are not interchangeable: pruning chart-owned storage CRDs could delete their stored custom resources. CoreDNS retains self-heal so lifecycle overwrites of tailnet forwarding can be repaired.

Any new sync-policy deviation requires its reason in [docs/architecture.md](../../docs/architecture.md) in the same change.

For any upgrade that migrates an on-disk schema, take a manual Longhorn snapshot **before deployment**, verify `readyToUse`, and record the rollback point. For an auto-synced Application, this means **before merging** the upgrade, including one escalated by Major Review. Reverting a chart does not reverse a database migration: rollback requires reverting the bump **and restoring the volume**. This is especially important for any volume without a backup tier, where the snapshot may be the only copy; verify actual volume enrollment rather than inferring it from an application's default StorageClass. Follow [pre-upgrade snapshot operations](../../docs/backup-storage.md#pre-upgrade-snapshots); record outstanding snapshots there and remove them after stable operation rather than leaving unmanaged copies indefinitely.

After promotion, verify the intended live revision, ArgoCD sync and health, storage behavior, and the actual UI or API path through its intended access boundary. For ArgoCD itself, check that `argocd-ha-helm` is Synced and Healthy and its component pods are Running and Ready. After rollback, also confirm that the reported chart version is the last known good one. Synced alone is not a runtime check. Keep remediation Git-convergent; reserve imperative changes for documented break-glass procedures. Static gate success is a prerequisite, not a runtime acceptance test.
