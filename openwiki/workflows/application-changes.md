---
type: change-workflow
title: Add, upgrade, and promote applications safely
description: Plan application layout, dependencies, exact Helm chart pins, validation, and deployment gates for the GitOps cluster. Prepare storage rollback before merging changes that automated reconciliation will deploy.
tags: [gitops, applications, helm, renovation, deployment, rollback]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-13T23:26:26.653Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-13T23:26:26.653Z" }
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
    Helm -->|Yes| Pin["Verify selected values.yaml and exact chart pin"]
    Helm -->|No| External["Review external manifests and source revision"]
    Pin --> Validate["Pre-commit and Fast Gate review"]
    External --> Validate
    Validate --> ReviewPath{"Eligible chart major?"}
    ReviewPath -->|Yes| Review["Major Review and required checks"]
    Review --> Verdict{"All four checks clear and safe?"}
    Verdict -->|Yes| Ready{"Persistent-data migration?"}
    Verdict -->|No or failed| Human["Human review"]
    Human --> Ready
    ReviewPath -->|No| Approval["Normal review or Dashboard approval as required"]
    Approval --> Ready
    Ready -->|Yes| Snapshot["Verify snapshot and restore plan before deployment"]
    Ready -->|No| Merge["Merge Git change"]
    Snapshot --> Merge
    Merge --> Policy{"Deployment policy"}
    Policy -->|Automated| Auto["ArgoCD reconciles on merge"]
    Policy -->|ArgoCD self-management| Wrapper["Parent auto-syncs child Application spec"]
    Wrapper --> HA["Diff then manually sync argocd-ha-helm"]
    Policy -->|Cross-repo proxy| Proxy["Validate upstream revision then manually sync proxy"]
    Auto --> Observe["Verify sync health and application behavior"]
    HA --> Observe
    Proxy --> Observe
```
Merge promotes auto-synced workloads, but ArgoCD's automated wrapper only advances the child spec; `argocd-ha-helm` is its sole manual gate. The proxy has a separate cross-repository gate, and migrations require snapshot/restore readiness before deployment.

## 1. Choose layout and order dependencies

**Use a directory when this repo owns supporting resources.** Create `apps/<app-name>/application.yaml` for the Helm Application and values, plus any local Ingress, ExternalSecret, or extra manifests. Add the parent Application to [apps/root.yaml](../../apps/root.yaml), pointing at the directory. Give it an `argocd.argoproj.io/sync-wave` annotation and update the wave comment header in that file.

**Use a standalone Application when there are no local supporting resources.** Create `apps/<app-name>.yaml`. The root Application discovers YAML directly under `apps/`, so no extra Application entry in `root.yaml` is needed. The standalone Application still needs its wave annotation and a wave-comment update. [anthropic-oauth-proxy.yaml](../../apps/anthropic-oauth-proxy.yaml) is the representative external-source case: it pulls `tailnet-microservices` `main`, path `k8s`, through Kustomize rather than maintaining local resource copies.

Order by dependencies, not just by the next unused number. The current outer waves are ESO **2**, Tailscale and ArgoCD ingress **4**, Longhorn **5**, Netdata and Radar **6**, Homarr **7**, proxy **8**, Phoenix **9**, and ArgoCD self-management **99** (automated parent, manually promoted child). Nested waves also matter: ESO installs its controller and CRDs before stores, and Tailscale orders DNSConfig, operator, and CoreDNS changes. See [reconciliation](../architecture/reconciliation.md) and the authoritative [architecture policy](../../docs/architecture.md).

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

For every Helm chart Application, set `spec.source.targetRevision` to an exact version such as `1.2.3`, not `1.*` or another range. This is a **chart version**, not an assumption about the container image version. Read the actual `values.yaml` for that selected chart release before setting keys, then inspect the rendered resources. Known value-key traps belong in [troubleshooting](../../docs/troubleshooting.md).

When converting an existing range, first compare the desired revision, Application deployment history, and live chart version. Pin to the live version to make range removal behavior-neutral; choose a different version only as an explicit upgrade plan. A stale lower pin can request a downgrade: the documented Longhorn incident involved a live `1.12.1` release later being reconciled toward `1.12.0`. Follow the [Longhorn downgrade diagnosis](../../docs/troubleshooting.md#longhorn-helm-sync-attempts-a-downgrade), not a forced downgrade.

Ranges are unsafe because rendering can resolve a different chart from the one ArgoCD later deploys, and ArgoCD can upgrade without a version-bump PR. `mise run validate:gitops` rejects floating chart revisions. Renovate's `rangeStrategy: pin` is a repair backstop, not permission to introduce ranges.

### Repair an HTTP chart repository by moving to OCI

A failed upstream `index.yaml` can break **every** Fast Gate run, not only that chart's upgrade PR, because validation renders all pinned charts. Homarr's HTTP index returned 404; its current Application uses GHCR instead. Follow [the repository-index diagnosis](../../docs/troubleshooting.md#chart-repository-index-returns-404) and treat this as a cross-file source migration:

1. Confirm upstream publishes the intended chart/version to OCI and compare the release `.tgz` digest with the old artifact. Homarr's `8.44.0` artifact was byte-identical; do not infer equivalence from matching names alone.
2. Change the Application's `spec.source.repoURL` to the scheme-less registry path, for example `ghcr.io/homarr-labs/charts`, keeping `chart: homarr` and the exact revision when the intent is only transport repair. ArgoCD uses OCI for this form; the validator constructs `oci://<repoURL>/<chart>`.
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

Radar disables Renovate automerge at every level because upgrades couple its UI, MCP surface, ClusterRole, and SQLite behavior. The final storage/secrets/ArgoCD review exception also disables automerge at every level. Storage and secrets are transitive dependencies, while ArgoCD must not silently advance Git ahead of its manual deployment gate. Their majors, plus Radar majors, retain Dependency Dashboard approval. Dashboard approval permits the update PR; it is not deployment approval and does not itself sync an Application. Shared presets can contribute other defaults; the local file is not a complete copy of inherited policy.

### Eligible majors: review before merge, not a new deployment gate

The major rule matches ArgoCD chart dependencies **except** `longhorn`, `external-secrets`, `argo-cd`, and `radar`. It adds `major-review` and sets Renovate `automerge: false`. The separate [Major Review workflow](../../.github/workflows/major-review.yml), not Renovate's automerge, can merge these PRs after review. This is the path for Homarr, Netdata, Tailscale Operator, and Phoenix majors; it replaces their former Dashboard checkbox.

The workflow runs when `major-review` is added to a Renovate-authored PR. It renders base and head with committed values, gathers chart metadata and the commit-range evidence, and checks rendered changes, manual steps and values compatibility, persistent-data migrations, and evidence completeness. Only a `safe` verdict with all four checks present and `clear` is merge-eligible. Persistent-data migrations **always escalate**, including apparently additive migrations: CI cannot verify a pre-upgrade snapshot or completed backup.

A merge also requires the review comment to be posted, required checks to pass, the reviewed head to remain unchanged, and no intervening base-branch change to the same Application file. Risk, incomplete evidence, failed renders or review runs, failed tailnet connectivity, and failed merge guards hand off to `needs-human` and the operator. Remove and re-add `major-review` to rerun. For auto-synced Applications, a successful review-driven merge still **deploys**; it does not introduce a manual ArgoCD gate or replace runtime verification.

See [Major Review execution and escalation](major-review.md) for detailed operation. Changes to `.github/major-review.md` or `major-review/src/reviewer/` require rerunning `mise run eval:major-review`; `mise run eval:check` supplies offline typechecking and tests. Follow [Major Review evaluation](../testing/major-review-evaluation.md) for fixtures, cases, and evaluation maintenance rather than treating the live review workflow as an eval.

## 4. Validate, document, and merge

Before committing, run the required changed-file checks:

```bash
pre-commit run --files <changed>
```

For chart or manifest changes, use the repository gate as well:

```bash
mise run validate:gitops
mise run ci
```

`validate:gitops` renders each exact-pinned, chart-backed Application found under `apps/` using its release name, namespace, committed `valuesObject`, and inline `values`. It rejects Helm `valueFiles` and `parameters`, which the renderer does not support. It runs strict kubeconform validation, but ignores missing schemas. **This is not proof of custom-resource semantics, admission behavior, ArgoCD reconciliation, or live health. It also does not render the proxy's external Kustomize source.** Validate that source deliberately before promotion.

`mise run ci` depends on both `hygiene` (all-file pre-commit checks, including YAML and Renovate/GitHub Actions schemas) and `validate:gitops` (chart rendering and schema validation). The repository-owned `Fast Gate` installs the Mise tools and runs this task on pull requests and pushes to `main` and `renovate/**`. Renovate branch pushes provide a check before PR creation under the inherited `prCreation: not-pending` policy. See [validation gates](../testing/validation-gates.md) for tool pins, hook behavior, and the testing boundary.

Keep one concern per commit and use an app-scoped conventional commit. Describe the actual parent or child Application changed, not a broader safety property the diff does not implement. If the change introduces a caveat, value-key trap, or new sync-policy exception, update the matching authoritative doc **in the same commit**: architecture for policy, adding-applications for patterns, troubleshooting for failures, or backup-storage for persistence. Do not hide durable operational knowledge only in a commit message or duplicate bootstrap commands.

Put durable knowledge in the relevant source docs, not directly in the generated `openwiki/` evidence index. Unless explicitly asked to edit generated pages, use the configured [OpenWiki Update workflow](../../.github/workflows/openwiki-update.yml) after source changes, and check its configuration and completed runs before assuming an automatic refresh occurred. It supports manual dispatch and a weekly schedule. For refresh operation and failure review, follow [validation gates](../testing/validation-gates.md). A failed refresh can still open an update PR containing completed pages; review and merge that partial progress so it becomes the baseline for the next scheduled update, rather than treating the whole run as having produced nothing.

## 5. Promote deliberately and prepare rollback first

For normal automated Applications, merge is the promotion step: ArgoCD reconciles the change with prune and self-heal, normally using server-side apply. Do not merge first and plan the data rollback later.

Preserve these exceptions at the correct layer:

- **ArgoCD self-management:** `argocd-ha` **auto-syncs** and only delivers the nested `argocd-ha-helm` Application spec. Merging an `argo-cd` version or values change advances that wrapper, not ArgoCD's running install. The child has no automated sync and is the **sole manual promotion gate**; do not add another parent gate or enable child auto-sync. Review live dependencies first, including Longhorn health and PVC provisioning if the proposed change needs persistent storage. Then run `argocd app diff argocd-ha-helm` and `argocd app sync argocd-ha-helm --prune` separately: diff exits 1 when changes exist, so do not chain them with `&&`. The explicit prune removes resources the new chart stops rendering.
- **Cross-repository proxy:** `anthropic-oauth-proxy` tracks another repo's `main`, but has no automated sync. An upstream merge changes desired source, not the live deployment. Its documented upstream CI does not gate manifest validity, so inspect the intended source and rendered manifests before manually syncing. Preserve that promotion gate rather than enabling auto-sync for convenience.
- **Deletion-sensitive resources:** keep `prune: false` on both `longhorn` and `longhorn-helm`, and on `coredns-tailscale`. Parent and child flags are not interchangeable: pruning chart-owned storage CRDs could delete their stored custom resources. CoreDNS retains self-heal so lifecycle overwrites of tailnet forwarding can be repaired.

For any upgrade that migrates an on-disk schema, take a manual Longhorn snapshot **before deployment**, verify `readyToUse`, and record the rollback point. For an auto-synced Application, this means **before merging** the upgrade, including one escalated by Major Review. Reverting a chart does not reverse a database migration: rollback requires reverting the bump **and restoring the volume**. This is especially important for un-tiered volumes such as Phoenix's SQLite PVC, where the snapshot may be the only copy. Follow [pre-upgrade snapshot operations](../../docs/backup-storage.md#pre-upgrade-snapshots); record outstanding snapshots there and remove them after stable operation rather than leaving unmanaged copies indefinitely.

After promotion, verify ArgoCD sync and health, the selected live revision, storage behavior, and the actual UI or API path through its intended access boundary. Keep remediation Git-convergent; reserve imperative changes for documented break-glass procedures. Static gate success is a prerequisite, not a runtime acceptance test.
