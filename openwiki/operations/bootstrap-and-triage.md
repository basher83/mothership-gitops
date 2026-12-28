---
type: operational-guide
title: Bootstrap, recovery, and reconciliation triage
description: Follow the canonical bootstrap and access checks, then distinguish Fast Gate failures from live reconciliation and workload problems. Recover self-managed ArgoCD by aligning Git and the live Applications before restoring its controller.
tags: [operations, bootstrap, argocd, troubleshooting, recovery, gitops]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-01919c715ed1079b64501582
    resource: repo://.github/arbitre.yaml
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
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Bootstrap, recovery, and reconciliation triage

## Start at the right authority

Use [README: Bootstrap](../../README.md#bootstrap) for prerequisites and deployment commands and [README: Recovery](../../README.md#recovery) for a full rebuild. Before deploying, verify `kubectl` access through Omni, activate the `helm` and `yq` pins in [Mise](../../mise.toml#L3-L10), and have the Infisical Machine Identity credentials ready. The Homebrew `argocd` CLI is for post-bootstrap inspection and the manual external-app sync gate. For orientation, see [Quickstart](../quickstart.md) and [Reconciliation](../architecture/reconciliation.md).

This repository owns what runs **on** the Omni-managed Talos cluster: Applications, secrets wiring, storage configuration, networking exposure, and workloads. [Omni-Scale](https://github.com/basher83/Omni-Scale) owns cluster lifecycle, machine classes, worker capacity, taints, and substrate troubleshooting. If a diagnosis reaches that boundary, stop here and hand it off; do not compensate by weakening workload HA requirements.

## Bootstrap ordering and adoption

Bootstrap deliberately precedes normal GitOps reconciliation:

- **Cilium before scheduling:** ArgoCD needs a functioning CNI. The README requires the explicit `MTU=1450` override; do not omit it or substitute an autodetected value. The substrate rationale belongs to Omni-Scale.
- **ESO before secret-store resources:** ESO CRDs must exist before ArgoCD applies `ClusterSecretStore` objects. The manually supplied `universal-auth-credentials` Secret is the documented bootstrap exception; normal secrets flow **Infisical → ESO → Kubernetes Secret**, never committed values. See [Secrets](../integrations/secrets.md) for the ownership chain.
- **Longhorn before its dependent workloads:** the README installs Longhorn without hooks to break the hook/ServiceAccount ordering problem. Namespace privilege requirements are also part of that procedure.
- **Helm-installed ArgoCD before self-management:** The README installs ArgoCD using the same chart and values that the self-managed Application will reconcile. [The bootstrap manifest](../../bootstrap/bootstrap.yaml) declares the `argocd` namespace and `root` Application pointing at `apps/` on `main`. Applying that manifest alone is not a replacement for installing the prerequisites.

The root orchestrates the platform through waves: secrets at 2, Tailscale and ArgoCD ingress at 4, storage at 5, monitoring and Radar at 6, dashboard at 7, the external OAuth proxy at 8, Phoenix at 9, and ArgoCD self-management at 99. ExternalSecrets precede their consumers within application stacks. See [the authoritative wave and exception table](../../docs/architecture.md#sync-waves).

### Adopt the bootstrap install, do not install beside it

The [README's ArgoCD install](../../README.md#L106-L122) fetches the canonical repository URL's `refs/heads/main` and reads `apps/argocd/ha-upgrade.yaml` from `FETCH_HEAD`. This matches the repository and branch that `root` will reconcile, rather than trusting a dirty working tree, a fork's remote, or cached `origin/main`. The `&&` chain stops on failure, so a failed fetch cannot fall through into an install. `helm repo add --force-update` refreshes the Argo Helm repository index before installation.

Bootstrap uses the exact **`argocd-ha-helm` release name**, `argo/argo-cd` chart version, and `valuesObject` extracted from that fetched Application. This lets self-management adopt the existing install instead of starting a second ArgoCD beside it. After adoption, the bootstrap Helm release record remains: **never run `helm uninstall argocd-ha-helm`**, which would delete the live ArgoCD.

### Merge-triggered ArgoCD self-management

Both the `argocd-ha` parent and `argocd-ha-helm` child **auto-sync with prune and self-heal**. The parent delivers the child's spec; the child reconciles the chart. **Merging an `argo-cd` change is the promotion and can restart ArgoCD itself; there is no later manual sync gate.** Never enable automerge or merge without the operator's go-ahead. A human must merge when they can watch the rollout. Review rendered changes and upgrade notes before merging, including every intervening minor when crossing a major. See [application changes](../workflows/application-changes.md) and [sync policy](../../docs/architecture.md#sync-policy-exceptions).

After bootstrap, monitor the Applications and verify that `argocd-ha-helm` is `Synced` and `Healthy` as the adoption check. No separate HA promotion is needed. On a rebuild, the README sets the current kubeconfig context's namespace to `argocd` for a `--core` inspection without a server login. Routine use should instead select the dedicated context below.

The [current values](../../apps/argocd/ha-upgrade.yaml) disable `redis-ha`: Redis is a disposable, single in-memory cache Deployment with no PVC or anti-affinity, not a persistent Redis HA tier dependent on Longhorn. Server and repo-server each have two replicas; the single controller handles the one cluster. The child retries failed syncs up to five times with exponential backoff (`5s`, factor `2`, capped at `3m`), so a transient self-replacement failure need not wait for another commit or manual sync. Retries cannot repair a controller that cannot run.

When a chart stops rendering a StatefulSet, automated prune leaves its PVCs in place; deletion of those PVCs is a separate deliberate cleanup. This does not relax the no-prune rules for `longhorn`, `longhorn-helm`, or `coredns-tailscale`.

## Establish access, then inspect without mutating

There are two independent choices: how Kubernetes is reached, and whether the ArgoCD CLI uses Kubernetes directly or the ArgoCD server.

| Access path | Operational meaning |
|---|---|
| Omni Kubernetes proxy | Primary administration path and authoritative lifecycle plane. |
| Tailscale Kubernetes API server proxy | Standing secondary Kubernetes access path, not a replacement for Omni lifecycle management or application ingress. External tailnet grants must be revalidated before recovery relies on them. |
| ArgoCD **core mode** | Uses kubeconfig and bypasses the ArgoCD API server and its RBAC. Authority comes from the Kubernetes identity, not a read-only ArgoCD session. |
| ArgoCD **server mode** | Uses the ArgoCD API and ArgoCD account/RBAC through Tailscale Ingress. Requires a valid server session and gRPC-web. |

Follow [ArgoCD CLI](../../docs/argocd-cli.md) for setup and [ADR-002](../../docs/adrs/ADR-002-enable-tailscale-api-server-proxy.md) for the secondary API path. **Kubeconfig contexts and ArgoCD CLI contexts are different stores:** `kubectl config get-contexts` describes Kubernetes cluster/user/namespace selection; `argocd context` describes CLI core/server selection in `~/.config/argocd/config`.

Core mode needs the `argocd` namespace. The dedicated `talos-prod-argocd` **kubeconfig context is created once per workstation**, not shipped with kubeconfig. Check it with `kubectl config get-contexts talos-prod-argocd`. If absent, or if its `NAMESPACE` is not `argocd`, use the same [Core Mode `set-context` block](../../docs/argocd-cli.md#core-mode): it sets or repairs cluster, user, and namespace from the selected source context. Then select it explicitly with `--core --kube-context talos-prod-argocd`. Do not modify the context generated by `tailscale configure kubeconfig`; regeneration drops the setting and changing a shared default affects other Kubernetes commands. `configmap "argocd-cm" not found` can be a namespace error, not a missing ArgoCD installation. An Omni call can also be waiting for browser authentication through `kubectl oidc-login`.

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

The CLI is Homebrew-managed, not pinned in `mise.toml` (which pins tools such as Helm and `yq`); the server follows the chart auto-synced from Git. **Version skew is therefore expected to be checked, not guessed.** The CLI guide records both client and live server at **v3.6.6**, chart `10.20.9`, on **2026-12-11**, after that day's v2.14 → v3.6 promotion (#94). This is a dated observation, not a guarantee of current versions. Core mode is especially sensitive to skew because it reads server-side ConfigMaps and CRDs directly.

**For v3 resource health, use `argocd app get` and its HEALTH column.** ArgoCD no longer stores per-resource health in Application `.status.resources`; `.status.resourceHealthSource` is `appTree`. Kubernetes inspection still supplies revision and operation-history evidence, but missing resource-health fields there are not a runtime failure.

## Post-major-upgrade tracking transition

After a merge promotes ArgoCD across a major version, **sync every Application once without `--prune` before merging any resource-removing changes**. v3 tracks resources by the `argocd.argoproj.io/tracking-id` annotation rather than the `argocd.argoproj.io/instance` label, and only writes that annotation on sync. If a resource leaves Git before its Application's first v3 sync, ArgoCD can miss it and leave it orphaned. Merely omitting prune does not prevent that omission; the sync-before-removal ordering is essential.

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

This writes tracking annotations without inadvertently promoting `main`. `--revision` does not change `spec.source.targetRevision`, which remains `main`, so the Application still shows `OutOfSync` until the next real promotion. The all-Application pass is not permission to bypass the cross-repository promotion review or the no-prune exceptions.

## Triage before requesting a sync

### First, separate Fast Gate from live reconciliation

Before promoting manifest changes, run focused pre-commit checks and use [`mise run ci`](../../mise.toml#L12-L33) for Fast Gate parity. It runs hygiene, workflow lint, exact-pinned Helm rendering with kubeconform, and offline chart-download retry tests. The gate does not query the cluster or prove CRD semantics, admission, reconciliation, or runtime health. A Fast Gate failure alone is not a reason to sync or restart anything.

| Failed check | Where to go |
|---|---|
| `validate:gitops` intermittently reports `context deadline exceeded` downloading a chart | Use the [chart download timeout runbook](../../docs/troubleshooting.md#chart-download-times-out-in-fast-gate). If the validator exhausts its retries or download budget, rerun the job after the host recovers. |
<!-- openwiki: broken internal link [../testing/validation-gates.md#repository-outages-affect-the-whole-gate] heading anchor "repository-outages-affect-the-whole-gate" does not exist in "../testing/validation-gates.md". Fix the href or restore the target, then delete this comment. -->
| `validate:gitops` repeatedly fails on the same chart, especially `index.yaml : 404 Not Found` across branches | Check the upstream chart source rather than repeatedly retrying. The validator skips retries for recognized `not found` errors. Follow [Repository outages affect the whole gate](../testing/validation-gates.md#repository-outages-affect-the-whole-gate) and the [chart repository index runbook](../../docs/troubleshooting.md#chart-repository-index-returns-404) before changing a source in Git. |
<!-- openwiki: broken internal link [../testing/validation-gates.md#local-entrypoints-and-installed-tools] heading anchor "local-entrypoints-and-installed-tools" does not exist in "../testing/validation-gates.md". Fix the href or restore the target, then delete this comment. -->
| `lint:workflows` reports a finding, or Mise cannot install `arbitre` | Check the finding and the [workflow lint configuration](../../.github/arbitre.yaml): the `correctness` profile treats missing version comments on SHA-pinned actions as errors. Use [Validation Gates](../testing/validation-gates.md#local-entrypoints-and-installed-tools) and the [workflow lint recovery runbook](../../docs/troubleshooting.md#workflow-lint-blocks-every-pr), not cluster remediation. |

### For a live symptom, start with access

```mermaid
flowchart TD
    A{"Access works?"} -->|No| B["Check Kubernetes context, namespace or server session"]
    A -->|Yes| C{"Controller can reconcile?"}
    C -->|No| D["Use controller-down recovery runbook"]
    C -->|Yes| E{"Desired and live differ?"}
    E -->|Yes| F["Inspect revision and ownership then fix Git"]
    E -->|No| G{"Runtime unhealthy?"}
    G -->|Yes| H["Inspect pods, PVCs and network path"]
    H --> I{"Substrate capacity or taint blocker?"}
    I -->|Yes| J["Stop and hand off to Omni-Scale"]
    G -->|No| K["Check stale operation history before any sync"]
```
*For live symptoms, check access first, then choose [controller recovery](#recover-self-managed-argocd-without-reapplying-the-fault), drift diagnosis, or workload triage. Reassess after each resolved blocker and stop at substrate ownership boundaries.*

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

The [Redis HA drain incident](../../docs/troubleshooting.md#argocd-redis-ha-replica-pending-or-drain-blocked) is historical, not the current Redis topology. During the **2026-12-07** Talos roll, three Redis HA replicas required anti-affinity and Longhorn RWO volumes across only three schedulable workers; draining one left no placement slot, while Longhorn's last-replica protection blocked the drain. The documented temporary live mitigation was `offline-replica-rebuilding=true`, not a general repair recommendation. Disabling the disposable Redis HA cache reached the cluster in the **2026-12-11** promotion (#94), which pruned the StatefulSet. Rolling back to chart `7.9.1` or re-enabling Redis HA on any chart can reintroduce the failure mode if the same placement and storage constraints apply.

For actual capacity, taint, machine-class, or cluster-template changes, hand off to Omni-Scale. Do not add tolerations or dilute workload HA merely to hide insufficient schedulable workers. Diagnose resource requests, selectors, taints, and worker availability before deciding which repository owns the fix.

## Recover self-managed ArgoCD without reapplying the fault

Before a risky `argo-cd` merge, use the [canonical state-export and recovery runbook](../../docs/troubleshooting.md#argocd-broken-after-an-argocd-ha-helm-sync). **The export contains secrets:** write outside the checkout with owner-only permissions, and never paste it into diagnostics or Git. The runbook uses `umask 077` with `argocd admin export`.

Prefer fix-forward while ArgoCD can run. If that is not viable, choose the branch based on whether it can still sync, not whether the UI opens:

- **Can still sync:** revert the bad merge on `main`; auto-sync applies the revert immediately, with no intervening live diff gate. `argocd app rollback` is not supported for an auto-synced Application.
- **Cannot sync:** use a cluster-admin kubeconfig and the [controller-down procedure](../../docs/troubleshooting.md#argocd-broken-after-an-argocd-ha-helm-sync), not a blind rollout restart. First revert **every** bad change, including failed fix-forwards, so `main` supplies the last-good child spec. Verify it matches the chosen good commit. Stop the application controller and wait for its pods to disappear, clear pending operations on **both `argocd-ha` and `argocd-ha-helm`**, then apply the last-good child Application spec. A running sync retains already-loaded state; an old parent operation can reapply the bad child spec even after Git is corrected.

**Keep Git and both Applications convergent before restoring the controller.** Only after that preparation should the runbook's exact-version, last-good Helm render be applied directly; its replica count starts the controller again. Otherwise self-heal can immediately redeploy the bad revision. Follow the canonical commands for force-conflict applies, removal of objects only the bad revision rendered, and last-resort secret-bearing state import; do not improvise `helm uninstall argocd-ha-helm`.

Verify the last-good chart version, `Synced` **and** `Healthy`, and that component pods are Running and Ready (completed Jobs excepted). **Synced only describes desired/live agreement, not runtime success.** Across a major version, inspect annotation-versus-label tracking and follow the tracking transition above.

## Mutation and recovery guardrails

- Default to committed, convergent desired-state changes. Use imperative fixes only in documented break-glass procedures, and leave Git convergent afterward. Automated sync normally includes prune and self-heal, so an ad hoc live edit is not a durable repair.
- **Never enable or request prune** for `longhorn`, `longhorn-helm`, or `coredns-tailscale`. Storage CRD pruning can delete stored custom resources; CoreDNS must survive Application removal.
- Preserve the manual gate for `anthropic-oauth-proxy`: review its [read-only diff](../../docs/argocd-cli.md#common-commands) before deliberately syncing the external repository's `main`. Do not add automated sync. This is distinct from ArgoCD self-management, where merge is promotion.
- The documented SSA `RollingUpdate` → `Recreate` failure permits a break-glass JSON patch removing stale `rollingUpdate` fields, or a reviewed resource replacement. These are exceptions, not routine repair steps. Keep Git convergent with `rollingUpdate: null`; follow [the exact procedure](../../docs/troubleshooting.md#deployment-strategy-change-stuck-serversideapply).

For full loss of the cluster, rebuild the substrate through Omni-Scale and then follow the README deployment sequence. Git restores configuration, **not workload data**: the README warns Longhorn data is lost unless backed up to S3. Validate backup coverage and restoration separately from Application sync status. Treat incident reports and dated runtime checks as diagnostic evidence to recheck, never as guarantees of present health.
