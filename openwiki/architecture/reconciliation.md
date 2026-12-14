---
type: architecture
title: ArgoCD reconciliation and ownership
description: How root, parent, and chart Applications divide reconciliation, local wave ordering, field ownership, and deployment promotion. Explains the separate deletion boundaries of pruning, finalizers, per-resource protection, storage reclamation, and backups.
tags: [argocd, gitops, reconciliation, promotion, storage]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-13T23:26:26.653Z
sources:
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
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-cc2828785988d51226a4241e
    resource: repo://renovate.json
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
generated: { by: "openwiki/0.9.0", at: "2026-12-13T23:26:26.653Z" }
---

# ArgoCD reconciliation and ownership

Git is desired state, but **a Git update is not always permission to deploy**. Most Applications reconcile automatically; `argocd-ha-helm` and the external Anthropic OAuth Proxy deliberately require manual sync. The `argocd-ha` parent auto-syncs only the child Application specification, not the ArgoCD chart. [Repository architecture](../../docs/architecture.md) documents policy exceptions; [AGENTS.md](../../AGENTS.md) makes preserving these boundaries a maintenance requirement.

## Entry point and ownership graph

Bootstrap installs Cilium, External Secrets Operator (ESO), Longhorn, and ArgoCD with Helm before applying the root Application. Those prerequisites break scheduling, CRD, and chart-hook bootstrap cycles; wave annotations are not a substitute for installing them. The current [bootstrap procedure](../../README.md#bootstrap) installs ArgoCD using the release name `argocd-ha-helm`, exact chart version, and values fetched from this repository's `main`, so later self-management adopts that install rather than starting a second controller. Older “non-HA” prerequisite summaries should not override those deploy commands. The Helm release record remains after adoption: **never run `helm uninstall argocd-ha-helm`**, which would delete live ArgoCD.

Applying [bootstrap/bootstrap.yaml](../../bootstrap/bootstrap.yaml) creates the `argocd` Namespace and the `root` Application, which tracks this repository's `main` at `apps/`, in project `default`, against the local Kubernetes API.

The root's discovery surface is the **top-level manifests in `apps/`**: [apps/root.yaml](../../apps/root.yaml) and the standalone [apps/anthropic-oauth-proxy.yaml](../../apps/anthropic-oauth-proxy.yaml). Its source does not enable directory recursion; it does not directly render every workload manifest beneath `apps/`. Do not confuse the file named `root.yaml` with the `root` Application: the Application itself is declared in bootstrap. Directory-backed parents then reconcile their own local manifests and nested chart Applications. The proxy is different: it renders `k8s` from `basher83/tailnet-microservices` `main`, rather than a directory in this repository. This is an ownership graph, not one recursive Helm release.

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
    A -->|"auto-sync child spec"| AH["argocd-ha-helm: sub-wave 1, manual gate"]
    AH -->|"manual child sync"| HA["ArgoCD with disposable in-memory Redis"]
    X -->|"manual promotion"| K["tailnet-microservices main at k8s"]
    E -.->|"secrets dependency"| T
    T -.->|"ingress dependency"| I
```
*Root discovery and nested reconciliation scopes, with two manual deployment gates; dotted edges indicate dependencies, not verified readiness.*

## Ordering is scoped, readiness must be checked

The outer sequence declared by the Application annotations is:

| Wave | Reconciliation scope and intent |
|---|---|
| 2 | External Secrets stack: chart Application at sub-wave 1, then Infisical ClusterSecretStores at sub-wave 2 |
| 4 | Tailscale Operator and ArgoCD Ingress; within the operator parent, DNSConfig defaults to wave 0, ExternalSecret is explicitly 0, chart Application is 1, CoreDNS Application is 5 |
| 5 | Longhorn storage and its ingress; the nested chart Application is at sub-wave 1 |
| 6 | Netdata and Radar |
| 7 | Homarr |
| 8 | External Anthropic OAuth Proxy, manual sync |
| 9 | Phoenix |
| 99 | ArgoCD self-management parent, automatic delivery of the manual chart Application specification |

ExternalSecrets use wave `0` within their parents to order secret definitions before consuming chart Applications. The numbers order resources in the **Application that applies them**: the root applies parent Application objects; each parent applies local resources and nested Application objects; chart children reconcile chart output separately. A child sub-wave `1` is not a cluster-wide wave before root wave `2`.

Do not read these annotations as proof that a controller is ready, an ExternalSecret has populated a Secret, a nameserver is available, or a PVC can bind. ArgoCD Ingress and the Tailscale parent even share outer wave `4`. The committed HA chart configuration contains diff customizations, not an Application-health dependency evaluator. Bootstrap prerequisites and live readiness checks remain necessary. The current bootstrap procedure asks for all apps to be healthy before self-management promotion; Redis no longer needs a Longhorn PVC. See [bootstrap and triage](../operations/bootstrap-and-triage.md) and [secrets](../integrations/secrets.md).

## Automatic convergence and intentional promotion gates

The normal policy is automated sync with `prune: true`, `selfHeal: true`, and `ServerSideApply=true`. Many directory parents also retry five times with exponential backoff starting at `5s`, factor `2`, capped at `3m`. This is bounded retry, not a dependency-readiness guarantee. The bootstrap root itself specifies automated prune and self-heal but no explicit SSA, retry, or recursive-directory option. The `argocd-ha` parent has automated prune/self-heal and SSA, but no retry stanza.

Preserve these boundaries when adding or refactoring Applications:

| Application | Policy boundary |
|---|---|
| `longhorn` | Automated, self-healing, **no automated prune** of its local resources and nested Application definitions |
| `longhorn-helm` | Automated, self-healing, **no automated prune** of chart-owned resources, especially CRDs; `CreateNamespace=true`, SSA, and `SkipDryRunOnMissingResource=true` |
| `coredns-tailscale` | Automated, self-healing, **no automated prune**; SSA and `RespectIgnoreDifferences=true` restore committed CoreDNS forwarding after Talos overwrites |
| `argocd-ha` | Automated prune/self-heal and SSA; delivers only the nested Application specification |
| `argocd-ha-helm` | **No automated sync**; SSA is enabled, but chart deployment remains manual |
| `anthropic-oauth-proxy` | **No automated sync**; `CreateNamespace=true` and SSA do not authorize deployment of external-repository `main` |

For ordinary auto-synced charts, merging an exact-pinned chart revision or values change is the promotion step. Chart versions are exact-pinned and Renovate proposes updates. ArgoCD chart changes are not auto-merged: merging changes Git and automatically updates the child specification, while the **single manual `argocd-ha-helm` gate** still controls the actual installation. See [application changes](../workflows/application-changes.md) for Renovate policy details.

For eligible chart majors, [Major Review](../workflows/major-review.md) provides an additional **merge authorization** path: it can merge a reviewed safe update after required checks pass; other outcomes escalate to a human. This is not an ArgoCD sync gate or a separate deployment mechanism. Once merged, the owning Application's sync policy still determines whether deployment is automatic or requires manual promotion.

The current [Tailscale chart Application](../../apps/tailscale-operator/application.yaml) pins `tailscale-operator` to `1.106.4`. It explicitly enables automated prune and self-heal, with `CreateNamespace=true`, `ServerSideApply=true`, and `RespectIgnoreDifferences=true`; there is no manual promotion gate for this chart.

For ArgoCD self-management, inspect the child diff before promoting it. Run these separately: `diff` exits `1` when differences exist, and its output must be reviewed before sync.

```bash
argocd app diff argocd-ha-helm
argocd app sync argocd-ha-helm --prune
```

The parent normally delivers the child spec without a manual sync. Syncing the parent alone does not deploy the chart. The explicit `--prune` in the promotion procedure removes resources the chart stopped rendering; it is not automated pruning. For a rebuilt cluster without an API session, use the documented `--core` procedure in [bootstrap and triage](../operations/bootstrap-and-triage.md).

The chart disables `redis-ha` in favor of a single disposable in-memory Redis Deployment with no PVC or required anti-affinity. The previous three-replica Redis HA topology on Longhorn RWO storage blocked worker drains; it is not the current persistence design. The manual gate also covers ArgoCD account/RBAC changes such as Radar's read-only `applications get` account, not just replica topology. See [Radar](../integrations/radar.md).

The proxy gate is a separate cross-repository contract: the architecture document records that upstream CI does not gate manifest validity, including bot tag bumps carrying `[skip ci]`. This repository intentionally tracks `main` rather than an exact SHA, so inspect the external revision and manifest changes before manually syncing `anthropic-oauth-proxy`. A moving source branch is not evidence of a validated release.

## Drift ownership: ignore only the fields another controller owns

Self-heal restores Git-owned desired state; it should not fight legitimate controller defaults or refreshed credentials. The manifests establish narrow exceptions:

- Directory parents such as Tailscale, Longhorn, and Radar ignore ESO-added `remoteRef.conversionStrategy`, `decodingStrategy`, and `metadataPolicy` across **all** `.spec.data[]` entries, with `RespectIgnoreDifferences=true`. The parent owns the ExternalSecret definition; ESO owns its defaults and materializes the Secret.
- The Tailscale chart values deliberately **omit the `oauth` block**. In this configuration the chart mounts the Secret named `operator-oauth`; it has no `oauth.clientId.existingSecret` or `oauth.clientSecret.existingSecret` support. Supplying those invented keys previously rendered a junk Secret that raced ESO. The parent's wave-0 [ExternalSecret](../../apps/tailscale-operator/externalsecret.yaml) owns `operator-oauth` through `creationPolicy: Owner`, refreshing `client_id` and `client_secret` from Infisical `CLIENT_ID` and `CLIENT_SECRET` every hour. The chart Application retains ignores for `/data`, `/metadata/annotations`, and `/metadata/labels` on that Secret, with `RespectIgnoreDifferences=true`.
- Selected parents ignore Service `/spec/externalName`. The HA chart configures global ignores for `/status/terminatingReplicas` on Deployments, StatefulSets, ReplicaSets, and DaemonSets. Because that config is inside the HA chart, it inherits the child's manual gate.

The ExternalSecret also templates `argocd.argoproj.io/sync-options: Prune=false` onto the generated `operator-oauth` Secret. This is **per-resource prune protection** for the handoff away from a formerly chart-rendered Secret, not an instruction for Helm to use an existing Secret and not protection against deletion through ESO ownership. See [secrets](../integrations/secrets.md) for the credential flow.

[CoreDNS reconciliation](../../apps/tailscale-operator/coredns-patch.yaml) is a deliberate counterexample to ignoring external writes: SSA plus self-heal restores the committed `ts.net` forwarding after Talos lifecycle events overwrite the ConfigMap. The committed target is `10.108.67.5`; if DNSConfig is recreated, verify the nameserver Service ClusterIP before trusting the restored forwarding:

```bash
kubectl get svc nameserver -n tailscale-operator -o jsonpath='{.spec.clusterIP}'
```

See [Tailscale networking](../integrations/tailscale-networking.md) for DNS and ingress behavior. For repeated drift, inspect the diff at the owning Application level before adding ignores. SSA also does not guarantee removal of obsolete fields: the troubleshooting guide documents `RollingUpdate` to `Recreate` transitions failing unless stale `rollingUpdate` fields are cleared. Prefer correct desired values over broad ignores or unreviewed resource replacement.

## Deletion safety is layered

**No single prune flag is universal deletion protection.** Review the whole ownership path before removing manifests or Applications.

1. **Automated pruning at each scope:** `root` has automated prune enabled. Removing a parent Application definition from its source is different from removing a resource inside a no-prune parent. `longhorn` disabling its own prune does not disable root's policy. `longhorn-helm` separately disables prune: the parent's setting cannot protect chart output if the child has prune enabled. A chart revision that stops rendering a CRD can otherwise make it prune-eligible; CRD deletion also removes its stored custom resources and can destroy the storage control plane.
2. **Application deletion/finalizers:** bootstrap `root`, the directory parents in `apps/root.yaml`, and the standalone proxy carry `resources-finalizer.argocd.argoproj.io`. Cascading Application deletion is a different path from automated pruning. The inspected nested Longhorn, CoreDNS, and HA chart Application manifests do not declare that finalizer; do not infer blanket cascade behavior or immunity from the parent policy alone. The CoreDNS no-prune comment expresses a preservation intent, not permission to delete its ancestors casually.
3. **Per-resource `Prune=false`:** the generated `operator-oauth` Secret has a targeted ArgoCD prune exemption. This does not disable pruning of sibling resources or deletion by Kubernetes owner-reference garbage collection; the ExternalSecret still declares `creationPolicy: Owner`. Diff ignores and prune exemptions solve different problems.
4. **PVC/PV reclamation:** the custom `longhorn-critical`, `longhorn-important`, and `longhorn-standard` StorageClasses all use `reclaimPolicy: Delete`. Deleting a consuming PVC can therefore reclaim its backing storage regardless of Longhorn Application prune settings. Protecting controllers and CRDs is not protecting workload data.
5. **Backup and restore protection:** backup enrollment and completed off-cluster copies are separate from all these policies. The default `longhorn` class has no automatic backups; verify the volume's recurring-job labels and advancing `status.lastBackupAt` rather than assuming a class name or Git reconstruction guarantees recovery. A chart rollback does not undo an on-disk migration.

Before destructive changes, inspect live Application finalizers and resource ownership, review the proposed prune set, and check affected PVC/PV reclaim policies and usable restore points. Use [storage and backups](../operations/storage-and-backups.md) for data protection rather than treating Git reconstruction as data recovery.

## What validation proves—and does not

The repository's `Fast Gate` runs `mise run ci`, including [validate-gitops.sh](../../scripts/validate-gitops.sh). The script finds chart Applications, rejects floating revisions, renders exact versions with committed values and CRDs, and validates rendered resources with kubeconform. It rejects unsupported Helm `valueFiles` and `parameters`; missing schemas are ignored.

[Major Review](../workflows/major-review.md) reuses this validator as its renderer: setting `RENDER_DIR` exports each validated chart render as `<Application-name>.yaml`. The workflow compares renders from the merge base and the reviewed PR head, using the reviewed head's validator for both. This supplies static chart-change evidence for merge authorization, not evidence of a successful live deployment. See [validation gates](../testing/validation-gates.md) for the broader check boundary; reviewer/model internals belong in Major Review.

That is useful static promotion evidence, **not** a live reconciliation or dependency test: it does not prove CRD semantics, admission behavior, nameserver IP correctness, secret refresh, storage provisioning, or runtime health. After a change, check the owning parent and child Applications separately, then the relevant controllers and workloads. `Synced`, `Healthy`, and the last operation result are separate signals: the documented Longhorn recovery case can leave a historical failed operation even after desired and live state converge. Do not force a downgrade or enable prune merely to clear an old failure badge.

Further source guidance: [architecture](../../docs/architecture.md), [bootstrap procedure](../../README.md#bootstrap), and [reconciliation troubleshooting](../../docs/troubleshooting.md).
