---
type: operational-guide
title: Bootstrap gates, recovery, and reconciliation triage
description: Follow the authoritative bootstrap and recovery procedure, then distinguish reconciliation drift, stale operation failures, runtime faults, and substrate capacity limits before requesting a sync.
tags: [operations, bootstrap, argocd, troubleshooting, recovery, gitops]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-13T23:26:26.653Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-cb5eccfa5885c550d7c54c72
    resource: repo://apps/anthropic-oauth-proxy.yaml
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-69ac02827b3e49059141ba91
    resource: repo://apps/tailscale-operator/application.yaml
  - id: openwiki-source-0c9c49dabff608a7c4bfef1c
    resource: repo://bootstrap/bootstrap.yaml
  - id: openwiki-source-090a6fa10cd42ac244e88dbd
    resource: repo://docs/adrs/ADR-001-tailscale-api-server-proxy-deferral.md
  - id: openwiki-source-17ad53d7bfd81cb5903a0b18
    resource: repo://docs/adrs/ADR-002-enable-tailscale-api-server-proxy.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-84aa6f5274f89a06259b8344
    resource: repo://docs/argocd-cli.md
  - id: openwiki-source-8889ba2f1aa87f54da837921
    resource: repo://docs/tailscale-networking.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-72b5d686f860ea86c8592080
    resource: repo://mise.toml
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "openwiki/0.9.0", at: "2026-12-13T23:26:26.653Z" }
---

# Bootstrap gates, recovery, and reconciliation triage

## Start at the right authority

Use [README: Bootstrap](../../README.md#bootstrap) for prerequisites and deployment commands and [README: Recovery](../../README.md#recovery) for a full rebuild. Do not treat this page as a second installation script. For orientation, see [Quickstart](../quickstart.md) and [Reconciliation](../architecture/reconciliation.md).

This repository owns what runs **on** the Omni-managed Talos cluster: Applications, secrets wiring, storage configuration, networking exposure, and workloads. [Omni-Scale](https://github.com/basher83/Omni-Scale) owns cluster lifecycle, machine classes, worker capacity, taints, and substrate troubleshooting. If a diagnosis reaches that boundary, stop here and hand it off; do not compensate by weakening workload HA requirements.

## Bootstrap ordering and the HA readiness gate

Bootstrap deliberately precedes normal GitOps reconciliation:

- **Cilium before scheduling:** ArgoCD needs a functioning CNI. The README requires the explicit `MTU=1450` override; do not omit it or substitute an autodetected value. The substrate rationale belongs to Omni-Scale.
- **ESO before secret-store resources:** ESO CRDs must exist before ArgoCD applies `ClusterSecretStore` objects. The manually supplied `universal-auth-credentials` Secret is the documented bootstrap exception; normal secrets flow **Infisical → ESO → Kubernetes Secret**, never committed values.
- **Longhorn before its dependent workloads:** the README installs Longhorn without hooks to break the hook/ServiceAccount ordering problem. Namespace privilege requirements are also part of that procedure.
- **Non-HA ArgoCD before self-management:** Helm installs the initial controller; [the bootstrap manifest](../../bootstrap/bootstrap.yaml) creates the `argocd` namespace and `root` Application pointing at `apps/` on `main`. Applying that manifest alone is not a replacement for installing the prerequisites.

The root orchestrates the platform through waves: secrets at 2, Tailscale and ArgoCD ingress at 4, storage at 5, monitoring and Radar at 6, dashboard at 7, the external OAuth proxy at 8, Phoenix at 9, and the HA gate at 99. ExternalSecrets precede their consumers within application stacks. See [the authoritative wave and exception table](../../docs/architecture.md#sync-waves).

### Adopt the bootstrap install, do not install beside it

The README's ArgoCD install fetches the canonical repository URL's `refs/heads/main` and reads `apps/argocd/ha-upgrade.yaml` from `FETCH_HEAD`. This matches the repository and branch that `root` will reconcile, rather than trusting a dirty working tree, a fork's remote, or cached `origin/main`. The `&&` chain stops on failure, so a failed fetch cannot fall through into an install. `helm repo add --force-update` refreshes the Argo Helm repository index before installation.

Bootstrap uses the exact **`argocd-ha-helm` release name**, `argo/argo-cd` chart version, and `valuesObject` extracted from that fetched Application. This lets self-management adopt the existing install instead of starting a second ArgoCD beside it. After adoption, the bootstrap Helm release record remains: **never run `helm uninstall argocd-ha-helm`**, which would delete the live ArgoCD.

### One manual ArgoCD promotion gate

**Wave 99 is not permission to upgrade automatically.** Wait for all bootstrap-managed apps to be healthy. The `argocd-ha` parent **auto-syncs** and delivers the nested `argocd-ha-helm` spec; **only `argocd-ha-helm` is manual**. Syncing the wrapper does not promote the chart. Review chart upgrade notes (every intervening minor when crossing a major), the desired revision, and the rendered diff before promoting the child.

The [current values](../../apps/argocd/ha-upgrade.yaml) disable `redis-ha`: Redis is a disposable, single in-memory cache Deployment with no PVC or anti-affinity, not a persistent Redis HA tier dependent on Longhorn. Server and repo-server each have two replicas; the single controller handles the one cluster.

Follow the [CLI gate procedure](../../docs/argocd-cli.md#common-commands). **Run diff alone, read it, then run sync as a separate action.** Diff exits **1 when changes exist**; do not chain it to sync with `&&` or paste both as an unattended block. For this ArgoCD gate, the reviewed promotion uses `argocd app sync argocd-ha-helm --prune` to remove resources the chart no longer renders, such as the former Redis HA StatefulSet, Deployments, and Services. StatefulSet PVCs remain; any desired deletion is a separate deliberate cleanup. This prune instruction never applies to `longhorn`, `longhorn-helm`, or `coredns-tailscale`.

On a rebuild, the README sets the current kubeconfig context's namespace to `argocd` before using `--core`, avoiding dependence on an ArgoCD server login. For routine use, prefer the dedicated namespaced context described below.

## Establish access, then inspect without mutating

There are two independent choices: how Kubernetes is reached, and whether the ArgoCD CLI uses Kubernetes directly or the ArgoCD server.

| Access path | Operational meaning |
|---|---|
| Omni Kubernetes proxy | Primary administration path and authoritative lifecycle plane. |
| Tailscale Kubernetes API server proxy | Standing secondary Kubernetes access path, not a replacement for Omni lifecycle management or application ingress. External tailnet grants must be revalidated before recovery relies on them. |
| ArgoCD **core mode** | Uses kubeconfig and bypasses the ArgoCD API server and its RBAC. Authority comes from the Kubernetes identity, not a read-only ArgoCD session. |
| ArgoCD **server mode** | Uses the ArgoCD API and ArgoCD account/RBAC through Tailscale Ingress. Requires a valid server session and gRPC-web. |

Follow [ArgoCD CLI](../../docs/argocd-cli.md) for setup and [ADR-002](../../docs/adrs/ADR-002-enable-tailscale-api-server-proxy.md) for the secondary API path. Core mode needs the `argocd` namespace: use a dedicated `talos-prod-argocd` kubeconfig context rather than altering the context generated by `tailscale configure kubeconfig`. `configmap "argocd-cm" not found` can be a namespace error, not a missing ArgoCD installation. An Omni call can also be waiting for browser authentication through `kubectl oidc-login`.

**Secondary-path authorization is cluster-admin, not merely connectivity.** [ADR-002's authorization and consequences](../../docs/adrs/ADR-002-enable-tailscale-api-server-proxy.md#authorization-and-external-policy) record a grant from `autogroup:member` to `tag:k8s-operator` with `system:masters` impersonation. Kubernetes' built-in binding gives every covered member identity cluster-admin. This is acceptable only while every tailnet member is intended to have that authority; revisit the grant **before** expanding tailnet membership or the operator-access population.

The grant and tag-ownership policy are managed **outside this repository**. The checked-in [`apiServerProxyConfig.mode: "true"`](../../apps/tailscale-operator/application.yaml) establishes authenticated proxy configuration, not proof of live policy enforcement. ADR-002's verification of the grant, tag, and matching Kubernetes binding is dated **2026-07-30**. Before recovery relies on this path, revalidate the live policy, tag ownership, and Kubernetes authorization, then test secondary Kubernetes access without disabling or demoting Omni. Success proves neither Omni recovery nor Talos administration or application ingress.

For historical reasoning, [ADR-001](../../docs/adrs/ADR-001-tailscale-api-server-proxy-deferral.md) deferred duplicate access while Omni worked; accepted ADR-002 superseded it after the **2026-04-03** certificate-expiry incident blocked the primary path for approximately two days. ADR-002 records adoption commit `76805e5ecbd47df1d68160e19bdaba3f557f862b`. These are historical decision evidence, not current live tests. [Recording and HA capabilities remain deferred](../../docs/adrs/ADR-002-enable-tailscale-api-server-proxy.md#deferred-capabilities): no audit/compliance requirement has been identified for Kubernetes session or API request event recording, and no demonstrated availability need justifies an HA ProxyGroup for this secondary path. A new audit or availability requirement calls for a new ADR.

Server mode reaches `argocd-ha-helm-server` through `argocd.tailfb3ea.ts.net`; TLS terminates at the Tailscale proxy while the backend runs with `server.insecure: true`. Use `--grpc-web` when establishing a fresh session. An expired-token error calls for reauthentication, not a sync. Keep passwords and tokens out of Git and diagnostic transcripts. Radar's API-key account has only `applications, get`; it is not an operator login or sync identity.

Start with read-only inspection, explicitly choosing the intended context:

```bash
argocd context
argocd version
argocd app list
argocd app get <app>
argocd app diff <app>
```

These application examples assume server mode. For configured core mode, use the documented prefix `--core --kube-context talos-prod-argocd`. Supplement with read-only Kubernetes inspection of Application status/history, pod events, PVCs, and relevant controller logs. Record the context, desired revision, sync status, health status, and operation phase separately.

The CLI is Homebrew-managed, not pinned in `mise.toml`; the server follows the manually promoted chart. **Version skew is therefore expected to be checked, not guessed.** The CLI guide records both client and live server at **v3.6.6**, chart `10.20.9`, on **2026-12-11**, after that day's v2.14 → v3.6 promotion (#94). This is a dated observation, not a guarantee of current versions. Core mode is especially sensitive to skew because it reads server-side ConfigMaps and CRDs directly.

**For v3 resource health, use `argocd app get` and its HEALTH column.** ArgoCD no longer stores per-resource health in Application `.status.resources`; `.status.resourceHealthSource` is `appTree`. Kubernetes inspection still supplies revision and operation-history evidence, but missing resource-health fields there are not a runtime failure.

## Post-major-upgrade tracking transition

After promoting ArgoCD across a major version, **sync every Application once without `--prune` before merging any resource-removing changes**. v3 tracks resources by the `argocd.argoproj.io/tracking-id` annotation rather than the `argocd.argoproj.io/instance` label, and only writes that annotation on sync. If a resource leaves Git before its Application's first v3 sync, ArgoCD can miss it and leave it orphaned. Merely omitting prune does not prevent that omission; the sync-before-removal ordering is essential.

For `anthropic-oauth-proxy`, a plain sync would promote the other repository's `main`. Instead, retrieve the **last successful revision** from the last `.status.history` entry and diff that revision:

```bash
rev=$(kubectl -n argocd get application anthropic-oauth-proxy \
  -o jsonpath='{.status.history[-1:].revision}')
argocd app diff anthropic-oauth-proxy --revision "$rev"
```

Proceed only after reading the diff and confirming it is empty (exit **0**). Then, as a separate action:

```bash
argocd app sync anthropic-oauth-proxy --revision "$rev"
```

This writes tracking annotations without inadvertently promoting `main`. `--revision` does not change `spec.source.targetRevision`, which remains `main`, so the Application still shows `OutOfSync` until the next real promotion. Review other manual gates deliberately as part of the all-Application pass; this migration is not permission to bypass their review or the no-prune exceptions.

## Triage before requesting a sync

```mermaid
flowchart TD
    A["Read desired revision, diff, health and operation history"] --> B{"Pods blocked by capacity or taints?"}
    B -->|Yes| C["Stop at Omni-Scale boundary"]
    B -->|No| D{"Desired and live resources differ?"}
    D -->|Yes| E["Inspect revision direction and field ownership"]
    E --> F["Commit convergent Git change or review manual gate"]
    D -->|No| G{"Runtime unhealthy or ingress unresolved?"}
    G -->|Yes| H["Inspect pods, PVCs, controllers and network path"]
    G -->|No| I{"Historical operation still Failed?"}
    I -->|Yes| J["Verify matching revision and resources"]
    J --> K["Use documented no-prune sync only if needed"]
    I -->|No| L["Do not mutate for an alert label alone"]
```
*The flow separates substrate blockers, desired/live drift, runtime failures, and stale failed-operation history; these dimensions can coexist, so reassess after each resolved blocker.*

### Desired/live drift: fix the cause in Git

Read both the parent and nested Application. A healthy workload can still be `OutOfSync`, and retrying a sync can make a healthy release worse if Git requests a downgrade. Compare `spec.source.targetRevision`, deployment history, and live chart version first.

The [Longhorn downgrade case](../../docs/troubleshooting.md#longhorn-helm-sync-attempts-a-downgrade) records a **2026-08-16** investigation where a stale `1.12.0` pin followed a running `1.12.1` release. The history established the downgrade trigger, not the hook's lost internal error. Its documented correction is Git-convergent: deliberately select the forward revision, disable the GitOps-incompatible pre-upgrade checker, and preserve no-prune policy on **both** Applications.

Not all differences are missing desired configuration. ESO defaults need parent-level `ignoreDifferences` covering every `.spec.data[]` entry and `RespectIgnoreDifferences=true`. ESO-managed Secrets and Tailscale-rewritten `ExternalName` fields also have documented ownership exceptions. Apply narrowly scoped ownership rules, not blanket ignores that hide real drift; consult [Troubleshooting](../../docs/troubleshooting.md).

### Stale failed operation: distinguish history from health

An Application can be `Synced` and `Healthy` while its last `operationState` remains `Failed`; Radar may continue reporting `gitops_operation_failed`. After verifying the corrected desired revision, live chart, and rendered resources agree, the Longhorn procedure permits one **no-prune sync of the matching revision** to refresh operation history. Verify the new phase is `Succeeded` and the Radar issue clears. If no ArgoCD API session is available, the same procedure documents a one-time Kubernetes operation request. It is not a general license to patch desired state or force a downgrade.

A Radar “spec changed” label is also insufficient evidence for mutation. The **2026-08-16** investigation found Application generation churn associated with a missing CRD status subresource. Check the live CRD, actual `.spec`, and desired/live diff; generation-only records do not justify a sync or rollback. See [Radar](../integrations/radar.md).

### Runtime and network failure: inspect the failing layer

`Progressing` commonly means unresolved ingress health or a Deployment waiting for schedulable pods. Inspect events before changing values. A chart-created ingress that is not used should be disabled in Git in favor of the local Tailscale Ingress pattern.

For UI access, distinguish Tailscale Ingress from Service annotation exposure: Ingress provides automatic TLS on 443, whereas `tailscale.com/expose` forwards the backend port. Proxy creation can fail under baseline PodSecurity; the operator namespace carries the privileged pattern. Initial certificate provisioning can delay first access.

For pod-to-tailnet access, inspect the egress Service, `DNSConfig` nameserver, and CoreDNS `ts.net` forwarding. Talos lifecycle events can overwrite CoreDNS; `coredns-tailscale` self-heals it without pruning. A recreated `DNSConfig` may change the nameserver ClusterIP, so revalidate the target rather than trusting an old value. See [Tailscale networking](../integrations/tailscale-networking.md) and [the repository networking guide](../../docs/tailscale-networking.md).

For capacity alerts, missing CPU/memory samples mean **unknown**, not zero. Radar's scheduling ledger uses allocatable capacity and requests, separately from the Metrics API and PromQL integrations; healthy Netdata does not prove those paths work. Likewise, Longhorn instance-manager PDBs allowing zero voluntary disruptions are documented storage protection, not permission to relax them. Use [Storage and backups](storage-and-backups.md) for maintenance and data-protection context.

### Substrate capacity: stop rather than dilute HA

The [Redis HA drain incident](../../docs/troubleshooting.md#argocd-redis-ha-replica-pending-or-drain-blocked) is historical, not the current Redis topology. During the **2026-12-07** Talos roll, three Redis HA replicas required anti-affinity and Longhorn RWO volumes across only three schedulable workers; draining one left no placement slot, while Longhorn's last-replica protection blocked the drain. The documented temporary live mitigation was `offline-replica-rebuilding=true`, not a general repair recommendation. Disabling the disposable Redis HA cache reached the cluster in the **2026-12-11** promotion (#94), which pruned the StatefulSet. Rolling back to chart `7.9.1` or re-enabling Redis HA on any chart can reintroduce the failure mode.

For actual capacity, taint, machine-class, or cluster-template changes, hand off to Omni-Scale. Do not add tolerations or dilute workload HA merely to hide insufficient schedulable workers. Diagnose resource requests, selectors, taints, and worker availability before deciding which repository owns the fix.

## Mutation and recovery guardrails

- Default to committed, convergent desired-state changes. Automated sync normally includes prune and self-heal, so an ad hoc live edit is not a durable repair.
- **Never enable or request prune** for `longhorn`, `longhorn-helm`, or `coredns-tailscale`. Storage CRD pruning can delete stored custom resources; CoreDNS must survive Application removal.
- Preserve manual gates for `argocd-ha-helm` and `anthropic-oauth-proxy`. The auto-synced `argocd-ha` parent only delivers the child's spec. The proxy is a cross-repository promotion gate, not an ordinary auto-synced workload.
- The documented SSA `RollingUpdate` → `Recreate` failure permits a break-glass JSON patch removing stale `rollingUpdate` fields, or a reviewed resource replacement. These are exceptions, not routine repair steps. Keep Git convergent with `rollingUpdate: null`; follow [the exact procedure](../../docs/troubleshooting.md#deployment-strategy-change-stuck-serversideapply).
- Before promoting manifest changes, run the repository's focused pre-commit checks and relevant `mise run ci` gate. Helm rendering and kubeconform validation are cluster-independent: they do not prove CRD semantics, admission, reconciliation, or runtime health. See [Validation gates](../testing/validation-gates.md).

For full loss of the cluster, rebuild the substrate through Omni-Scale and then follow the README deployment sequence. Git restores configuration, **not workload data**: the README warns Longhorn data is lost unless backed up to S3. Validate backup coverage and restoration separately from Application sync status. Treat incident reports and dated runtime checks as diagnostic evidence to recheck, never as guarantees of present health.
