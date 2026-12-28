---
type: integration
title: Radar access, authority, and persistent timeline
description: Radar's shared tailnet UI and MCP service, broad cluster-wide reads including Secrets, separate get-only ArgoCD token, and persistent SQLite timeline. Explains independent automated reconciliation paths and capability-specific validation.
tags: [radar, mcp, argocd, tailscale, authorization, observability]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-3317c37c8efcc638f3359745
    resource: repo://.github/workflows/fast-gate.yml
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-e99714b8d7455d6ca787a7a0
    resource: repo://apps/external-secrets/clustersecretstore.yaml
  - id: openwiki-source-2c27f199195c739deb177b51
    resource: repo://apps/radar/application.yaml
  - id: openwiki-source-43093880452438aeb38f6088
    resource: repo://apps/radar/externalsecret.yaml
  - id: openwiki-source-e7c972b26605fcc74c026229
    resource: repo://apps/radar/ingress.yaml
  - id: openwiki-source-fc3a9fe016d902b929474928
    resource: repo://apps/radar/networkpolicy.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-72b5d686f860ea86c8592080
    resource: repo://mise.toml
  - id: openwiki-source-cc2828785988d51226a4241e
    resource: repo://renovate.json
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
  - id: openwiki-source-5fceb0da89de63f348b7b6fb
    resource: repo://scripts/validate-gitops.test.sh
  - id: openwiki-source-589c4b9f6c1d98a51110564e
    resource: repo://specs/radar-in-cluster.md
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Radar access, authority, and persistent timeline

Radar is the single-cluster, single-operator Kubernetes UI and MCP server for `talos-prod-01`. It complements `kubectl` and the existing Kubernetes MCP path with curated issues, topology, resource relationships, deduplicated events, filtered pod logs, and change history. Its canonical Git-rendered desired-versus-live diffs use the ArgoCD API, not just Kubernetes annotations.

**Two independent credentials define its authority:** the chart-managed Kubernetes ServiceAccount supplies cluster reads, while a dedicated get-only ArgoCD account supplies canonical diffs. Neither expands the other's permissions. MCP tool advertising and agent confirmation prompts are not authorization boundaries.

## Request flow and trust boundary

```mermaid
flowchart TD
    UI["Operator browser: UI /"] --> TS["Tailscale identity and TLS"]
    MCP["Operator MCP client: /mcp"] --> TS
    TS --> PX["Radar Tailscale Ingress proxy"]
    PX --> NP["TCP 9280: namespace AND all stable proxy labels"]
    NP --> RD["Radar Service and pod: allowed tailnet Host"]
    RD --> SA["Chart ServiceAccount: shared broad reads"]
    SA --> KAPI["Kubernetes API: Secret values, logs, RBAC, CRDs, metrics"]
    RD --> TOKEN["Dedicated get-only ArgoCD token"]
    TOKEN --> ARGO["ArgoCD API: Git-rendered desired versus live diffs"]
    INF["Infisical /radar/ARGOCD_TOKEN"] --> ESO["External Secrets Operator"]
    ESO --> SEC["radar-argocd-token/token"]
    SEC --> TOKEN
    RD --> DB["SQLite on Longhorn PVC"]
    POD["Ordinary cluster pod"] -.-> DENY["ClusterIP bypass denied"]
```
*Every UI and MCP caller shares broad Kubernetes read authority, including Secret values, and a separate get-only ArgoCD credential; the proxy-only ingress boundary protects both.*

The expected endpoints are:

- UI: `https://radar.tailfb3ea.ts.net/`
- MCP: `https://radar.tailfb3ea.ts.net/mcp`

Radar deliberately uses `auth.mode: none`: Tailscale device/user authorization and TLS are the external access controls. There is no Radar OIDC, proxy auth, per-user Kubernetes impersonation, or new human RoleBinding. All UI and MCP callers share the process's authority. This is an explicit single-operator exception, not a multi-user authentication design; expanding the audience or changing the tailnet trust boundary requires a separate auth decision. Personal MCP client configuration remains workstation state, outside this repository.

The local [Ingress](../../apps/radar/ingress.yaml) uses class `tailscale`, hostname `radar`, and default backend Service `radar:9280`. Chart Ingress and HTTPRoute creation are disabled. The proxy preserves `radar.tailfb3ea.ts.net` as the HTTP `Host`, so chart values explicitly include it in `allowedHosts`. Since chart 1.18.3, unknown Hosts receive HTTP 403 when `auth.mode: none`; successful network delivery alone does not prove the Host check passes. This allowlist is not user authentication. The [NetworkPolicy](../../apps/radar/networkpolicy.yaml) prevents ordinary workloads from bypassing Tailscale via the ClusterIP:

- It selects pods with `app.kubernetes.io/name: radar` and `app.kubernetes.io/instance: radar`.
- Its only allowed peer combines namespace `tailscale-operator` **and** the four proxy labels: `tailscale.com/managed: "true"`, `tailscale.com/parent-resource: radar`, `tailscale.com/parent-resource-ns: radar`, and `tailscale.com/parent-resource-type: ingress`.
- Namespace and pod selectors belong to the **same** `from` item, so they are ANDed. Splitting them would widen access.
- Only TCP `9280` is admitted. Egress is not restricted by this policy.

The generated proxy `app` UUID is not a stable selector. Recheck operator labels after upgrades. A wrong proxy selector fails closed by making Radar unavailable; do not repair it with a namespace-wide or node-wide allow rule. See [Tailscale networking](tailscale-networking.md).

## Broad reads are not confidentiality restrictions

The current [Helm configuration](../../apps/radar/application.yaml) and the spec's **2026-12-11 RBAC Revision** authorize broad cluster-wide reads. **Anyone reaching Radar can read every Secret value in the cluster.** `rbac.secrets: true` enables Helm release discovery because Helm stores releases as `helm.sh/release.v1` Secrets, but it is not limited to Helm Secrets. Non-mutating Kubernetes verbs do not protect confidentiality.

Chart-managed RBAC also includes pod logs, RBAC objects, CertificateSigningRequests, admission webhooks and policies, Metrics API reads, and supported CRD groups such as ArgoCD, Cilium, and External Secrets. `additionalCrdGroups` adds `tailscale.com` and `generators.external-secrets.io`; `traffic` and `metrics` permissions are enabled. The revision records no write verbs except the pre-existing `create` on `selfsubjectaccessreviews`, an authorization check rather than a workload mutation. Secret-enabled rules also cover credential-bearing VictoriaMetrics, MetalLB BGPPeer, and kagent kinds; the revision records those API groups as absent, not prohibited forever.

Helm writes (`rbac.helm`), pod exec, port-forward, self-upgrade, and node-runtime access remain disabled; workload and node mutation remain outside the approved authority. Keep both `viewNodeRuntime` and `crdGroups.all` off: either grants `get` on `nodes/proxy`, which reaches the kubelet API and is **not** safely read-only. Radar Cloud is disabled too.

Radar may advertise write MCP tools, but advertising and agent confirmation prompts do not grant write authority. Enabling write rules or `nodes/proxy` changes the authority of **every** caller and requires separate review. Logs can contain application data despite redaction. Neither log access nor Secret reads are scoped to the human caller, and the broad ServiceAccount can read the stored ArgoCD token as a Kubernetes Secret without changing what that token itself may do.

### Dedicated ArgoCD authority

The [ArgoCD Helm values](../../apps/argocd/ha-upgrade.yaml) define only an API-key-capable local account and Application read policy:

```yaml
accounts.radar: apiKey
```

```text
p, role:radar, applications, get, */*, allow
g, radar, role:radar
```

This is not an admin or personal token and grants no `sync`, `update`, `delete`, `action`, or `override` authority. The pinned API endpoint is `http://argocd-ha-helm-server.argocd.svc.cluster.local`, matching the server's internal insecure HTTP mode. Radar sets `insecureTls: false`; a future HTTPS endpoint must retain TLS verification rather than enabling an insecure exception. Do not route the in-cluster integration through the Tailscale ingress.

The token flows from Infisical project `mothership-s0-ew`, environment `prod`, path `/radar/ARGOCD_TOKEN`, through [ClusterSecretStore `infisical-radar`](../../apps/external-secrets/clustersecretstore.yaml), into the [ExternalSecret](../../apps/radar/externalsecret.yaml). ESO refreshes hourly and owns Secret `radar/radar-argocd-token`, projecting only key `token`. Helm references that key rather than storing a token value in values or release state.

The chart supplies `RADAR_ARGOCD_TOKEN` from the Secret. Radar reads environment-managed integration settings at startup and makes the Settings card read-only. Rotation therefore requires minting a replacement token, updating Infisical, waiting for ESO, and rolling the Deployment; verify connectivity before revoking the old token. Never include the token value in Git, command output, evidence, or documentation. See [Secrets](secrets.md).

## Deployment and promotion lifecycle

Parent `radar` is at root sync wave 6, after Tailscale and Longhorn. Its children use wave 0 for NetworkPolicy and ExternalSecret, wave 1 for `radar-helm`, and wave 2 for Ingress. Parent and child use automated sync, prune, and self-heal. The parent ignores the ESO-added `conversionStrategy`, `decodingStrategy`, and `metadataPolicy` defaults on every `.spec.data[].remoteRef` entry. `RespectIgnoreDifferences=true` applies the same exclusions during sync. If the parent is OutOfSync while `radar-helm` is Synced, inspect the parent’s ExternalSecret diff first; these exclusions do not cover arbitrary drift or establish that the Secret is ready.

The child Application is named `radar-helm`, but **`releaseName: radar` must remain explicit**: rendered Service, PVC, and instance labels must match the locally owned Ingress and NetworkPolicy. The chart is exactly pinned to `1.23.1`; the spec's `1.10.0` artifact receipt and original render checks are historical. [Renovate](../../renovate.json) disables Radar automerge at every update level because chart updates can change MCP tools, generated RBAC, and storage behavior. Radar majors additionally require Dependency Dashboard approval and are explicitly excluded from the eligible-chart Major Review merge path; that workflow does not replace Radar's manual review requirement. See [Application changes](../workflows/application-changes.md) for the broader upgrade workflow.

Account policy and consumer configuration have **different owners**, not one shared Application or sync wave. [apps/root.yaml](../../apps/root.yaml) declares parent `radar` at wave 6, sourcing `apps/radar`, and parent `argocd-ha` at wave 99, sourcing `apps/argocd`. The latter delivers child `argocd-ha-helm` at its own sub-wave 1; that child renders the ArgoCD account and policy. Radar's child `radar-helm` renders the consumer settings, while parent `radar` owns the local ExternalSecret, NetworkPolicy, and Ingress. The ClusterSecretStore is delivered separately by parent `external-secrets` at root wave 2. Wave numbers order resources within their owning reconciliation; they are not a cross-Application token-readiness gate.

1. Review and publish the ArgoCD account/policy change independently. **Both `argocd-ha` and `argocd-ha-helm` now auto-sync with prune and self-heal.** Merging is the promotion step, not a later manual child sync. Before merging, render the account ConfigMaps and inspect the full child diff, including unrelated HA drift; choose a time to watch ArgoCD reconcile itself. Renovate disables `argo-cd` automerge at every update level.
2. Wait until the account and get-only policy are live, then mint the dedicated token and transfer it directly to Infisical. Auto-sync does not create the external token for you.
3. Publish the store, ExternalSecret, Secret reference, and Radar settings separately. Their own automated reconciliation delivers the consumer integration; token rotation still needs a Radar rollout after ESO refresh.
4. Validate both credentials and the canonical diff path, not only ArgoCD application health.

The deployment spec's instructions to manually sync both parent and child are historical, not the current rollout procedure. Its 2026-08-16 account rollout used selective ConfigMap synchronization because the HA child had unrelated workload drift; that is not today's deployment gate. Its observed ArgoCD chart `7.9.1` is also historical: the current repository manifest pins `10.20.12`. Render against the actual selected charts rather than copying historical version assumptions. If self-management breaks the controller, it cannot sync itself back: follow [ArgoCD recovery](../../docs/troubleshooting.md#argocd-broken-after-an-argocd-ha-helm-sync), not a blind retry or uninstall. See [Reconciliation](../architecture/reconciliation.md).

## Persistent timeline

Radar runs one replica with SQLite timeline storage, retention `168h`, and maximum size `800Mi` on a `1Gi` `ReadWriteOnce` PVC using `longhorn-standard`. Seven days is a target bounded by the storage cap, not an unconditional retention guarantee. The spec's chart `1.10.0` inspection established `Recreate` and rejection of multiple replicas for this configuration; recheck these invariants against the current `1.23.1` render rather than treating the old artifact inspection as current chart proof. The cap leaves room for pruning before the volume fills.

`longhorn-standard` places the replaceable timeline in the weekly, four-week backup tier. If SQLite fails, inspect the PVC, mount, permissions, and diagnostics rather than silently reverting to memory. Reverting a failed chart-version change preserves the persistence configuration; removing the whole application under prune can delete its PVC. Preserve a backup first if the history matters. See [Storage and backups](../operations/storage-and-backups.md).

## Capacity is not telemetry

| Surface | Data source or dependency | Interpretation |
|---|---|---|
| Scheduling capacity | Node allocatable capacity and pod requests | Works without a metrics backend |
| Actual CPU/memory samples | Kubernetes Metrics API plus ServiceAccount permission | Unavailable samples are unknown, not zero |
| PromQL and historical metrics | Configured Prometheus-compatible endpoint | Separate from the Metrics API |
| Cost and traffic | OpenCost and Hubble Relay or another supported source respectively | Separate integrations, not core requirements |

The deployment intentionally does not install metrics-server, Prometheus, VictoriaMetrics, OpenCost, or Hubble Relay. `rbac.metrics: true` is already explicit, as is `rbac.traffic: true`; permission does not supply an API or telemetry backend. The troubleshooting guide's **2026-12-11** check still found no `metrics.k8s.io` APIService and no Prometheus or VictoriaMetrics workload. Live CPU/memory needs a working, validated Metrics API in addition to the already-enabled RBAC. On Talos, metrics-server also needs verifiable kubelet serving certificates, a substrate concern for `../Omni-Scale`, not a reason to weaken TLS verification. Netdata may independently collect CPU, memory, disk, and cgroup telemetry, but supplies neither a Radar Metrics API nor a configured PromQL connection automatically.

Missing samples can produce `metricsAvailable: false` in MCP `top_resources` without invalidating the scheduling ledger or core UI/MCP health. Metrics `403` responses were recorded under the original 2026-08-16 RBAC; with metrics reads now enabled, investigate a fresh denial rather than accepting it as the intended policy. See [the troubleshooting explanation](../../docs/troubleshooting.md#radar-shows-no-cpu-or-memory-samples-while-netdata-is-healthy).

## Symptom-to-source navigation

| Symptom | Start here | Boundary to check |
|---|---|---|
| Tailnet timeout or unreachable UI/MCP | [Ingress](../../apps/radar/ingress.yaml), [NetworkPolicy](../../apps/radar/networkpolicy.yaml), [Tailscale networking](tailscale-networking.md) | Ingress status, stable proxy labels, TCP 9280 admission; do not widen the allow rule |
| HTTP 403 after a Radar upgrade | [Host troubleshooting](../../docs/troubleshooting.md#radar-returns-403-through-tailscale-ingress), [Radar values](../../apps/radar/application.yaml) | Preserved Host and `allowedHosts` first; distinguish Host rejection from Kubernetes API authorization errors |
| Parent `radar` OutOfSync while `radar-helm` is Synced | [Radar parent](../../apps/root.yaml), [ESO defaults troubleshooting](../../docs/troubleshooting.md#externalsecret-causes-parent-app-outofsync) | Remote-reference defaults and `RespectIgnoreDifferences`, not ArgoCD's account values |
| ArgoCD integration disconnected or diff falls back to annotations | [ExternalSecret](../../apps/radar/externalsecret.yaml), [Radar values](../../apps/radar/application.yaml), [account policy](../../apps/argocd/ha-upgrade.yaml) | ESO Ready, key name, rollout after rotation, internal URL, Application `get`; never dump the token |
| History disappears or SQLite fails | [Persistence values](../../apps/radar/application.yaml), [failure handling](../../specs/radar-in-cluster.md#failure-handling-and-rollback), [storage operations](../operations/storage-and-backups.md) | Bound PVC, mount, permissions, diagnostics, and storage mode |
| Capacity is visible but actual CPU/memory is absent | [Metrics troubleshooting](../../docs/troubleshooting.md#radar-shows-no-cpu-or-memory-samples-while-netdata-is-healthy) | Metrics API availability separately from already-enabled RBAC and Netdata |
| ArgoCD controller fails after an account/chart change | [Self-management recovery](../../docs/troubleshooting.md#argocd-broken-after-an-argocd-ha-helm-sync) | Both parent and child auto-sync; reconcile Git and the live desired revision before restoring a broken controller |

For general cluster access and triage, see [Bootstrap and triage](../operations/bootstrap-and-triage.md).

## Focused upgrade checks

**Schema gate.** The repository's [Fast Gate](../../.github/workflows/fast-gate.yml) runs `mise run ci`, which includes hygiene checks, workflow linting, `validate:gitops`, and offline tests of chart-download retry behavior. The [render validator](../../scripts/validate-gitops.sh) rejects floating chart revisions and renders chart Applications using their committed inline values, release name (or Application name if unset), and destination namespace. It runs strict kubeconform validation on the rendered resources, skipping resources with missing schemas. A green gate shows that the covered charts render and pass the available schemas. It does not review the meaning of rendered RBAC rules or establish CRD semantics, live reconciliation, proxy selection, effective ArgoCD token scope, MCP behavior, or SQLite retention across a rollout.

**Rendered manifest and RBAC review.** Read the [deployment spec](../../specs/radar-in-cluster.md#verification-and-acceptance-criteria) together with its **2026-12-11 RBAC Revision** and the current chart values. The original Secret-read exclusions and dated metrics denials are superseded. Before promotion, render the pinned charts and verify one ClusterIP Service, one replica, SQLite arguments and `/data`, PVC, `Recreate`, restricted security context, and no chart Ingress/HTTPRoute. Inspect generated RBAC for the intended broad reads (including Secrets, RBAC, admission, metrics, logs, and selected CRDs), no workload writes, and no exec, port-forward, or `nodes/proxy`; `create selfsubjectaccessreviews` is the documented exception. Check the NetworkPolicy's target labels against the rendered Radar pods, the tailnet `allowedHosts` value, the get-only ArgoCD ConfigMaps, and the Secret reference and URL **without resolving the token**. Run schema checks, appropriate server-side Application dry-runs, `pre-commit run --files <exact changed files>`, and `git diff --check`.

**Live checks.** After reconciliation, prove the boundaries separately:

- Parent and child are `Synced`/`Healthy`, the pod is ready, the PVC is bound, and diagnostics show SQLite and its configured bounds.
- An authorized tailnet client loads the UI, initializes MCP, lists tools, and completes a read such as `get_dashboard`.
- The live Ingress proxy has all four required labels in `tailscale-operator` and can reach Radar. Confirm a non-matching ordinary pod cannot reach `radar.radar.svc:9280`; reviewing the policy YAML alone does not prove either result.
- The actual ServiceAccount allows the intended cluster-wide reads, including Secrets and pod logs, while denying Deployment create/patch, exec, port-forward, and `nodes/proxy`. Verify metrics authorization separately from whether the Metrics API returns actual samples. Test authorization without dumping Secret values. The spec warns that `kubectl auth can-i --as=...` through the Tailscale API proxy returned the caller's broader authority; it used a short-lived ServiceAccount token directly against the API instead.
- ESO is Ready and the Secret has the expected key name, the integration connects, and a diff returns the canonical ArgoCD path rather than annotation fallback. Verify the Radar token allows Application `get` but denies `sync`, `update`, `delete`, `action`, and `override`.
- A normal rollout preserves earlier timeline events. Do not force an imperative restart just to manufacture this check.

**Historical evidence, not current live health:** on 2026-08-16 the spec recorded tailnet HTTP 200, denied ordinary-pod bypass, MCP initialization and successful dashboard/log reads, read-only credential checks, and a canonical diff with source `argocd-api`. A normal Secret-backed rollout retained 42 changes older than the replacement pod, establishing cross-restart SQLite retention. Metrics were unavailable while core functionality remained healthy. These observations demonstrate the validation method and past acceptance; rerun focused checks after changes. ArgoCD health alone does not prove network isolation, MCP behavior, authorization, or persistence. See [Validation gates](../testing/validation-gates.md).
