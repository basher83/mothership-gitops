---
type: architecture
title: ArgoCD reconciliation and ownership
description: How bootstrap hands off to the root, directory, and chart Applications; how waves and field ownership affect reconciliation; and when Git changes request a rollout. Explains self-management recovery and the separate deletion boundaries of pruning, finalizers, storage reclamation, and backups.
tags: [argocd, gitops, reconciliation, promotion, storage]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-3317c37c8efcc638f3359745
    resource: repo://.github/workflows/fast-gate.yml
  - id: openwiki-source-84f5c24d0ac40db4ba785af6
    resource: repo://.github/workflows/major-review.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-cb5eccfa5885c550d7c54c72
    resource: repo://apps/anthropic-oauth-proxy.yaml
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-7fa1bba47b84b688ae60e20b
    resource: repo://apps/external-secrets/application.yaml
  - id: openwiki-source-e99714b8d7455d6ca787a7a0
    resource: repo://apps/external-secrets/clustersecretstore.yaml
  - id: openwiki-source-fe1284d994b28082f8ac7238
    resource: repo://apps/longhorn/application.yaml
  - id: openwiki-source-46444257958d4885627f5032
    resource: repo://apps/longhorn/ingress.yaml
  - id: openwiki-source-0e8d661c9fdd6bf2f78501e0
    resource: repo://apps/longhorn/storageclasses.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-69ac02827b3e49059141ba91
    resource: repo://apps/tailscale-operator/application.yaml
  - id: openwiki-source-fa0dd12986b948c1ba53ce09
    resource: repo://apps/tailscale-operator/coredns-patch.yaml
  - id: openwiki-source-b7f96a7985ec920687f9106d
    resource: repo://apps/tailscale-operator/coredns/configmap.yaml
  - id: openwiki-source-fbe0f15137db77f736d702f1
    resource: repo://apps/tailscale-operator/dnsconfig.yaml
  - id: openwiki-source-c088d22b7993227b716e3dbf
    resource: repo://apps/tailscale-operator/externalsecret.yaml
  - id: openwiki-source-0c9c49dabff608a7c4bfef1c
    resource: repo://bootstrap/bootstrap.yaml
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-a6b37dd33dd7684e105183b7
    resource: repo://docs/backup-storage.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-72b5d686f860ea86c8592080
    resource: repo://mise.toml
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-cc2828785988d51226a4241e
    resource: repo://renovate.json
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# ArgoCD reconciliation and ownership

Git is desired state, but **the owning Application's sync policy determines when a change requests a live rollout**. Merging a chart or values change promotes it for an auto-synced Application, including ArgoCD itself. A human controls when an ArgoCD change merges, not a later manual chart sync. The external `anthropic-oauth-proxy` deliberately retains a manual sync gate. See the [sync policy exceptions](../../docs/architecture.md#sync-policy-exceptions) and [maintenance rules](../../AGENTS.md#L54-L64).

This repository owns the platform and workloads after the Omni-managed Talos substrate exists: Applications, ingress, secrets wiring, storage configuration, monitoring, and workload manifests. [Omni-Scale](https://github.com/basher83/Omni-Scale) owns cluster templates, machine classes, node requirements, SideroLink, and the rationale for substrate constraints such as Cilium MTU. If reconciliation is blocked by node capacity, taints, or machine-class requirements, route the change to the substrate owner rather than working around it in workload manifests.

## Entry point and ownership graph

The [bootstrap procedure](../../README.md#bootstrap) installs Cilium, External Secrets Operator (ESO), Longhorn, and ArgoCD with Helm before applying the root Application. Those prerequisites break scheduling, CRD, and chart-hook bootstrap cycles; wave annotations are not a substitute for installing them. The procedure installs ArgoCD with release name `argocd-ha-helm` and the exact chart version and values fetched directly from this repository's `main`. Later self-management adopts that install instead of starting a second controller. The Helm release record remains after adoption: **never run `helm uninstall argocd-ha-helm`**, which would delete live ArgoCD.

Applying [bootstrap/bootstrap.yaml](../../bootstrap/bootstrap.yaml#L10-L39) declares the `argocd` Namespace and the `root` Application, which tracks this repository's `main` at `apps/`, in project `default`, against the local Kubernetes API. The root discovers the **top-level manifests in `apps/`**: [apps/root.yaml](../../apps/root.yaml) and the standalone [apps/anthropic-oauth-proxy.yaml](../../apps/anthropic-oauth-proxy.yaml). Despite its name, `apps/root.yaml` defines the directory-backed parents, not the `root` Application itself. Root's source does not enable directory recursion. Each parent applies its own local manifests and nested Application specs; each chart child reconciles its own rendered resources. The proxy instead sources `k8s` from `basher83/tailnet-microservices` `main`.

```mermaid
flowchart TD
    B["Helm prerequisites and bootstrap.yaml"] --> R["root Application: main at apps/"]
    R --> F["apps/root.yaml: parent Applications"]
    R --> X["Standalone proxy Application: wave 8"]
    F --> E["external-secrets: wave 2"]
    E --> EH["external-secrets-helm: sub-wave 1"]
    E --> ES["ClusterSecretStores: sub-wave 2"]
    F --> T["tailscale-operator: wave 4"]
    T --> D["DNSConfig and ExternalSecret: sub-wave 0"]
    T --> TH["tailscale-operator-helm: sub-wave 1"]
    T --> C["coredns-tailscale: sub-wave 5, no prune"]
    C --> CM["kube-system CoreDNS ConfigMap"]
    F --> I["argocd-ingress: wave 4"]
    F --> L["longhorn: wave 5, no prune"]
    L --> LH["longhorn-helm: sub-wave 1, no prune"]
    F --> W["Netdata and Radar: 6, Homarr: 7, Phoenix: 9"]
    F --> A["argocd-ha: wave 99, automatic"]
    A -->|"auto-sync child spec"| AH["argocd-ha-helm: sub-wave 1, automatic"]
    AH -->|"auto-sync chart resources"| HA["ArgoCD with disposable in-memory Redis"]
    X -->|"manual sync"| K["Proxy resources from tailnet-microservices main at k8s"]
    E -.->|"secrets dependency"| T
    T -.->|"ingress dependency"| I
```
*Root applies Application specs, including the proxy's; the manual gate controls deployment of the proxy's resources. Dotted edges show dependencies, not verified readiness.*

## Ordering is scoped, readiness must be checked

The [root-level annotations](../../apps/root.yaml#L1-L19) and the [standalone proxy annotation](../../apps/anthropic-oauth-proxy.yaml#L1-L8) declare this order:

| Wave | Reconciliation scope |
|---|---|
| 2 | External Secrets stack: chart Application at sub-wave 1, then Infisical ClusterSecretStores at sub-wave 2 |
| 4 | Tailscale Operator and ArgoCD Ingress; within the operator parent, DNSConfig defaults to wave 0, ExternalSecret is explicitly 0, chart Application is 1, CoreDNS Application is 5 |
| 5 | The [Longhorn parent](../../apps/root.yaml#L127-L166) owns the local storage manifests and [ingress](../../apps/longhorn/ingress.yaml); its [nested chart Application](../../apps/longhorn/application.yaml#L3-L19) is at sub-wave 1 |
| 6 | Netdata and Radar |
| 7 | Homarr |
| 8 | External Anthropic OAuth Proxy, manual sync |
| 9 | Phoenix |
| 99 | ArgoCD self-management parent; both parent and chart child auto-sync |

ExternalSecrets use wave `0` within their parents to order secret definitions before consuming chart Applications. Wave numbers are local to the Application applying the resource: a child sub-wave `1` is not a cluster-wide wave before root wave `2`. The wave on the `root` Application itself is not the Application's internal schedule.

Do not read these annotations as proof that a controller is ready, an ExternalSecret has populated a Secret, a nameserver is available, or a PVC can bind. ArgoCD Ingress and the Tailscale parent share outer wave `4`. The [ArgoCD chart configuration](../../apps/argocd/ha-upgrade.yaml#L51-L72) contains diff customizations, not an Application-health dependency evaluator. **A parent's successful delivery of a child spec does not prove the child's workloads are healthy.** After bootstrap, check that `argocd-ha-helm` adopted its install and is `Synced` and `Healthy`; Redis no longer needs a Longhorn PVC. See [bootstrap and triage](../operations/bootstrap-and-triage.md) and [secrets](../integrations/secrets.md).

## Automatic convergence and intentional promotion gates

The normal policy is automated sync with `prune: true`, `selfHeal: true`, and `ServerSideApply=true` (SSA). Many directory parents retry five times with exponential backoff starting at `5s`, factor `2`, capped at `3m`. This handles transient failures; it is not a dependency-readiness guarantee. The bootstrap root specifies automated prune and self-heal but no explicit SSA, retry, or recursive-directory option.

| Application | Policy boundary |
|---|---|
| `longhorn` | Automated, self-healing, **no automated prune** of local resources and nested Application definitions |
| `longhorn-helm` | Automated, self-healing, **no automated prune** of chart-owned resources, especially CRDs; `CreateNamespace=true`, SSA, and `SkipDryRunOnMissingResource=true` |
| `coredns-tailscale` | Automated, self-healing, **no automated prune**; uses SSA to restore CoreDNS forwarding after Talos overwrites, and sets `RespectIgnoreDifferences=true` |
| `argocd-ha` | Automated prune/self-heal and SSA; delivers the nested Application spec, with no retry stanza |
| `argocd-ha-helm` | Automated prune/self-heal and SSA; deploys ArgoCD itself, with five retries, `5s` initial backoff, factor `2`, and `3m` cap |
| `anthropic-oauth-proxy` | **No automated sync**; `CreateNamespace=true` and SSA do not authorize deployment of external-repository `main` |

**Renovate controls PRs, not sync.** Chart Applications use exact versions. [Renovate's rules](../../renovate.json#L13-L74) propose version changes but disable automerge at every update level for `argo-cd`, `longhorn`, `external-secrets`, and `radar`. Selected other charts can auto-merge under their release-age and grouping rules. For example, the [Tailscale chart Application](../../apps/tailscale-operator/application.yaml) pins `tailscale-operator` to `1.106.6` and independently enables automated prune and self-heal with `CreateNamespace=true`, SSA, and `RespectIgnoreDifferences=true`. Renovate also sets [`lockFileMaintenance.prCreation: immediate`](../../renovate.json#L10-L12) so the weekly maintenance PR opens inside its window rather than waiting for checks, missing the window, and occupying a branch slot without a PR. See [application changes](../workflows/application-changes.md) for the policy matrix.

**Major Review authorizes merge, not deployment.** For eligible chart majors, the [workflow](../../.github/workflows/major-review.yml#L9-L64) runs on a `major-review` label event for a PR authored by `renovate[bot]` and skips duplicate runs once the label cycle has a verdict. It requires a `merge` outcome, a posted review, passing required checks, no intervening base-branch change to reviewed Application files, and a matching reviewed head at merge. Other outcomes or failures escalate to a human. The four no-automerge charts' majors stay behind Dependency Dashboard approval rather than the configured Major Review route. After merge, the owning Application's sync policy still controls deployment. See [Major Review](../workflows/major-review.md).

**The proxy requires a separate sync.** Its [Application](../../apps/anthropic-oauth-proxy.yaml#L12-L25) intentionally tracks external `main` rather than an exact SHA. The [repository architecture](../../docs/architecture.md#L34-L45) records that upstream CI does not gate manifest validity, including bot tag bumps carrying `[skip ci]`. Inspect the external revision and manifest changes before manually syncing `anthropic-oauth-proxy`.

### ArgoCD self-management: merge is the rollout

The [`argocd-ha` parent](../../apps/root.yaml#L332-L357) reconciles the nested Application spec; [`argocd-ha-helm`](../../apps/argocd/ha-upgrade.yaml) independently renders and reconciles ArgoCD's chart resources. **Both scopes automate prune and self-heal.** Obtain the operator's go-ahead and merge when the operator can watch the rollout. This also applies to configuration such as [Radar](../integrations/radar.md)'s API-only account and read-only `applications get` policy, which the child deploys on merge.

Automatic sync does not reattempt a failed sync of the same commit by itself. The [child's explicit retry policy](../../apps/argocd/ha-upgrade.yaml#L75-L89) handles transient failures during self-replacement; it is not unlimited recovery. If ArgoCD can still reconcile, a fix-forward or Git revert can converge automatically. If it cannot run, **it cannot sync itself back**. Before restoring the controller, align `main` and the live child Application with the last good spec. With the controller stopped, clear pending operations on both parent and child: an old parent operation can otherwise reapply the bad spec even after Git is corrected. Apply the last good chart render directly to restore the controller only after those steps. Export state before risky changes and follow the [break-glass runbook](../../docs/troubleshooting.md#argocd-broken-after-an-argocd-ha-helm-sync) rather than expecting an automated Application rollback.

The [chart disables `redis-ha`](../../apps/argocd/ha-upgrade.yaml#L45-L51) in favor of a single disposable in-memory Redis Deployment without a PVC or anti-affinity. The [former three-replica topology](../../docs/troubleshooting.md#L8-L28) used required anti-affinity and Longhorn RWO volumes on just three schedulable workers, which blocked worker drains. Do not treat the old topology as the current persistence design.

## Drift ownership: ignore only the fields another controller owns

Self-heal restores Git-owned desired state; it should not fight legitimate controller defaults or refreshed credentials. The manifests establish narrow exceptions:

- Directory parents such as [Tailscale](../../apps/root.yaml#L71-L96), Longhorn, and Radar ignore ESO-added `remoteRef.conversionStrategy`, `decodingStrategy`, and `metadataPolicy` across **all** `.spec.data[]` entries, with `RespectIgnoreDifferences=true`. The parent owns the ExternalSecret definition; ESO owns its defaults and materializes the Secret.
- The [Tailscale chart values](../../apps/tailscale-operator/application.yaml#L15-L44) deliberately **omit the `oauth` block**. The chart mounts `operator-oauth` and has no `oauth.clientId.existingSecret` or `oauth.clientSecret.existingSecret` support. Supplying those keys previously rendered a junk Secret that raced ESO. The parent's wave-0 [ExternalSecret](../../apps/tailscale-operator/externalsecret.yaml) owns `operator-oauth` through `creationPolicy: Owner`, refreshing `client_id` and `client_secret` from Infisical `CLIENT_ID` and `CLIENT_SECRET` every hour. The chart Application retains ignores for `/data`, `/metadata/annotations`, and `/metadata/labels` on that Secret, with `RespectIgnoreDifferences=true`.
- Selected parents ignore Service `/spec/externalName`. The [ArgoCD chart](../../apps/argocd/ha-upgrade.yaml#L58-L69) globally ignores `/status/terminatingReplicas` on Deployments, StatefulSets, ReplicaSets, and DaemonSets. That configuration deploys through the chart child's automated sync.

The ExternalSecret also templates `argocd.argoproj.io/sync-options: Prune=false` onto the generated `operator-oauth` Secret. This protects that resource from ArgoCD pruning during the handoff from the formerly chart-rendered Secret. It neither tells Helm to use an existing Secret nor protects against deletion through ESO ownership.

[CoreDNS reconciliation](../../apps/tailscale-operator/coredns-patch.yaml) is a deliberate counterexample to ignoring external writes: SSA plus self-heal restores the committed `ts.net` forwarding after Talos lifecycle events overwrite the ConfigMap. The [committed target](../../apps/tailscale-operator/coredns/configmap.yaml#L41-L49) is `10.108.67.5`; if DNSConfig is recreated, verify the nameserver Service ClusterIP before trusting the restored forwarding:

```bash
kubectl get svc nameserver -n tailscale-operator -o jsonpath='{.spec.clusterIP}'
```

See [Tailscale networking](../integrations/tailscale-networking.md) for DNS and ingress behavior. For repeated drift, inspect the diff at the owning Application before adding ignores. SSA also does not guarantee removal of obsolete fields: [troubleshooting](../../docs/troubleshooting.md) documents `RollingUpdate` to `Recreate` transitions failing unless stale `rollingUpdate` fields are cleared. Prefer correct desired values over broad ignores or unreviewed resource replacement.

## Deletion safety is layered

**No single prune flag is universal deletion protection.** Review the whole ownership path before removing manifests or Applications.

1. **Automated pruning at each scope:** `root` has automated prune enabled. Removing a parent Application from `root`'s source is different from removing a resource inside a no-prune parent. `longhorn` disabling its own prune does not disable root's policy. `longhorn-helm` separately disables prune: the parent's setting cannot protect chart output if the child has prune enabled. A chart revision that stops rendering a CRD can otherwise make it prune-eligible; deleting a CRD also removes its stored custom resources and can destroy the storage control plane.
2. **Application deletion and finalizers:** bootstrap `root`, the directory parents in `apps/root.yaml`, and the standalone proxy carry `resources-finalizer.argocd.argoproj.io`. Cascading Application deletion is a different path from automated pruning. The nested Longhorn, CoreDNS, and ArgoCD Application manifests do not declare that finalizer. Do not infer blanket cascade behavior or immunity from the parent policy alone.
3. **Per-resource `Prune=false`:** the exemption on the generated `operator-oauth` Secret does not disable pruning of siblings or deletion by Kubernetes owner-reference garbage collection. The ExternalSecret still declares `creationPolicy: Owner`. Diff ignores and prune exemptions solve different problems.
4. **PVC/PV reclamation:** the custom `longhorn-critical`, `longhorn-important`, and `longhorn-standard` [StorageClasses](../../apps/longhorn/storageclasses.yaml) all use `reclaimPolicy: Delete`. Deleting a consuming PVC can therefore reclaim its backing storage regardless of Longhorn Application prune settings.
5. **Backup and restore:** backup enrollment and completed off-cluster copies are separate from all these policies. The default `longhorn` class has no automatic backups; verify the volume's recurring-job labels and advancing `status.lastBackupAt`. A chart rollback does not undo an on-disk migration.

Before destructive changes, inspect live Application finalizers and resource ownership, review the proposed prune set, and check affected PVC/PV reclaim policies and usable restore points. See [storage and backups](../operations/storage-and-backups.md).

## What validation proves—and does not

[Fast Gate](../../.github/workflows/fast-gate.yml#L1-L33) runs `mise run ci` on PRs and on pushes to `main` and `renovate/**`. The Renovate branch trigger [provides a check result before PR creation](../../docs/architecture.md#L119-L130) under the inherited `prCreation: not-pending` policy. The [CI task](../../mise.toml#L24-L35) includes [validate-gitops.sh](../../scripts/validate-gitops.sh#L60-L160) and an offline test of its chart-download retry. The validator scans local chart Applications under `apps/`, rejects floating revisions and unsupported Helm `valueFiles` or `parameters`, renders exact versions with committed values and CRDs, and checks the output with kubeconform, ignoring missing schemas. It does not render the external proxy's `k8s` source.

[Major Review](../../.github/workflows/major-review.yml#L66-L91) reuses the validator: `RENDER_DIR` exports each validated chart render as `<Application-name>.yaml`. The workflow compares renders from the merge base and the reviewed PR head, using the reviewed head's validator for both. This supplies static chart-change evidence for merge authorization, not evidence of a successful live deployment. See [validation gates](../testing/validation-gates.md) for the broader check boundary.

Neither check proves live reconciliation, CRD semantics, admission behavior, nameserver IP correctness, secret refresh, storage provisioning, or runtime health. After promotion, check the owning parent and child Applications separately, then the relevant controllers and workloads. `Synced`, `Healthy`, and the last operation result are separate signals: the documented Longhorn recovery can leave a historical failed operation even after desired and live state converge. Do not force a downgrade or enable prune merely to clear an old failure badge.

For workload-specific ownership, see [workload services](workload-services.md).
