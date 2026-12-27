---
type: integration
title: Infisical and External Secrets ownership
description: How scoped Infisical stores deliver credentials through External Secrets Operator to chart consumers, and how ArgoCD preserves operator ownership and stable encryption keys.
tags: [secrets, infisical, external-secrets, argocd, gitops]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-7fa1bba47b84b688ae60e20b
    resource: repo://apps/external-secrets/application.yaml
  - id: openwiki-source-e99714b8d7455d6ca787a7a0
    resource: repo://apps/external-secrets/clustersecretstore.yaml
  - id: openwiki-source-9c995ad348bebe925b4f6eb6
    resource: repo://apps/homarr/application.yaml
  - id: openwiki-source-c73149c21a982a90d94e73bf
    resource: repo://apps/homarr/externalsecret.yaml
  - id: openwiki-source-fe1284d994b28082f8ac7238
    resource: repo://apps/longhorn/application.yaml
  - id: openwiki-source-5ff7c0f70398fd0a2646c58b
    resource: repo://apps/longhorn/externalsecret.yaml
  - id: openwiki-source-91ebca0dfdbe22c520b46e7b
    resource: repo://apps/netdata/application.yaml
  - id: openwiki-source-155e3309abd363b4e5146cae
    resource: repo://apps/netdata/externalsecret.yaml
  - id: openwiki-source-d79ebd0d118d70abd0f9ffe5
    resource: repo://apps/phoenix/application.yaml
  - id: openwiki-source-475210d1643a07a702c646d9
    resource: repo://apps/phoenix/externalsecret.yaml
  - id: openwiki-source-2c27f199195c739deb177b51
    resource: repo://apps/radar/application.yaml
  - id: openwiki-source-43093880452438aeb38f6088
    resource: repo://apps/radar/externalsecret.yaml
  - id: openwiki-source-fc3a9fe016d902b929474928
    resource: repo://apps/radar/networkpolicy.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-69ac02827b3e49059141ba91
    resource: repo://apps/tailscale-operator/application.yaml
  - id: openwiki-source-c088d22b7993227b716e3dbf
    resource: repo://apps/tailscale-operator/externalsecret.yaml
  - id: openwiki-source-84d4c5fec7272d14cce2d242
    resource: repo://docs/adding-applications.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Infisical and External Secrets ownership

The ownership rule is **Infisical → External Secrets Operator (ESO) → Kubernetes Secret → workload**. Git holds references, key mappings, and chart configuration, never secret values. The only manually created Secret exception is ESO's universal-auth bootstrap credentials; application credentials belong in Infisical, not ad hoc Kubernetes Secrets.

## Bootstrap and scoped access

[ClusterSecretStores](../../apps/external-secrets/clustersecretstore.yaml) all use `https://app.infisical.com`, project `mothership-s0-ew`, environment `prod`. Each store fixes a different `secretsPath`, so an ExternalSecret selects a path by choosing its store and then names keys within that scope. These are provider lookup scopes, not evidence of separate Infisical identities or namespace-level authorization: all six stores reference the same bootstrap Secret.

Before the stores can authenticate, create namespace `external-secrets` and securely provision Secret `universal-auth-credentials` there with keys `clientId` and `clientSecret`. Follow the authoritative [README bootstrap procedure](../../README.md#bootstrap). Do not commit its contents or expose them in troubleshooting output. The stores explicitly reference that namespace and those keys.

```mermaid
flowchart TD
    Bootstrap["Manual Universal Auth bootstrap Secret"] --> Stores["Per-path ClusterSecretStores"]
    Infisical["Infisical project mothership-s0-ew, prod"] --> Stores
    Git["Git-owned wave-zero ExternalSecrets"] --> ESO["ESO reconciliation, refreshInterval 1h"]
    Stores --> ESO
    ESO --> Secrets["ESO-owned Kubernetes Secrets"]
    Secrets --> Charts["Chart-configured consuming workloads"]
    Secrets --> Phoenix["Phoenix stable encryption keys"]
    Secrets --> Radar["Radar ArgoCD token"]
```
*Bootstrap authentication and scoped lookups feed ESO-owned Secrets; workloads consume the resulting keys through their chart configuration.*

## Ordering, refresh, and lifecycle

There are two levels of sync waves; wave zero is not the cluster-wide installation order:

- The `external-secrets` parent Application is root wave **2**. Inside it, [`external-secrets-helm`](../../apps/external-secrets/application.yaml#L1-L23) is wave **1** and installs CRDs and the controller; the stores are wave **2**.
- Consumer parents follow: Tailscale **4**, Longhorn **5**, Netdata and Radar **6**, Homarr **7**, Phoenix **9**.
- Within each consumer directory, its ExternalSecret is wave **0** and its Helm Application is wave **1**. This expresses that credentials must precede chart consumers. Still verify ESO readiness and target Secret creation rather than treating a wave annotation as proof that credentials are available.

All six application ExternalSecrets use `external-secrets.io/v1`, `refreshInterval: 1h`, and `creationPolicy: Owner`. Git/ArgoCD owns the ExternalSecret specification; ESO creates and owns the target Secret and refreshes its data from Infisical. Treat deletion or renaming of an owner ExternalSecret as a Secret lifecycle change, not harmless manifest cleanup. Do not hand-edit the generated Secret as the durable fix for a bad upstream value.

A successful refresh proves delivery to Kubernetes, **not application reload**. The manifests do not establish an automatic restart or application-specific reload contract. When rotating credentials, separately verify that the running consumer has adopted them; use a reviewed restart/reload procedure when needed. Encryption keys require a different decision from replaceable API tokens.

## Delivery contracts

The following are key names and references only, not values. Each row's remote keys are relative to its store's path.

| Store and path | Remote key → Kubernetes Secret key | Target Secret and consumer |
|---|---|---|
| `infisical-tailscale`, `/tailscale-operator` | `CLIENT_ID` → `client_id`; `CLIENT_SECRET` → `client_secret` | `tailscale-operator/operator-oauth`; [chart configuration](../../apps/tailscale-operator/application.yaml) omits `oauth` entirely so the chart mounts this Secret |
| `infisical-homarr`, `/homarr` | `HOMARR_DB_KEY` → `db-encryption-key` | `homarr/db-encryption`; Homarr database encryption |
| `infisical-netdata`, `/netdata` | `CLAIMING_TOKEN` → `NETDATA_CLAIM_TOKEN`; `CLAIMING_ROOM` → `NETDATA_CLAIM_ROOMS` | `netdata/netdata-claiming`; [both parent and child](../../apps/netdata/application.yaml) use `envFrom.secretRef` |
| `infisical-longhorn`, `/longhorn` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINTS` → same names | `longhorn-system/longhorn-backup-credentials`; chart `defaultSettings.backupTargetCredentialSecret` |
| `infisical-phoenix`, `/phoenix` | `PHOENIX_SECRET`, `PHOENIX_ADMIN_SECRET` → same names | `phoenix/phoenix-secret`; Phoenix chart auth secret injection |
| `infisical-radar`, `/radar` | `ARGOCD_TOKEN` → `token` | `radar/radar-argocd-token`; chart `argocd.existingSecret` and `argocd.existingSecretKey` |

The Netdata `remoteRef` entries are authoritative: its source comment uses different names, but the actual lookups are `CLAIMING_TOKEN` and `CLAIMING_ROOM`.

### Tailscale: omit chart Secret generation

The Tailscale chart has **no supported `oauth` existing-Secret key**. Omit the entire `oauth` block so it mounts the ESO-created `operator-oauth`. The [Application comment](../../apps/tailscale-operator/application.yaml) records that the old unsupported existing-Secret configuration rendered a junk Secret and raced ESO on every sync. Do not reintroduce `oauth.clientId.existingSecret` or `oauth.clientSecret.existingSecret`.

The [ExternalSecret target template](../../apps/tailscale-operator/externalsecret.yaml) projects `argocd.argoproj.io/sync-options: Prune=false` onto `operator-oauth`. This protects the ESO-owned Secret from ArgoCD pruning during the historical chart-to-ESO ownership transition, when the chart stopped rendering the same name. It is **not comprehensive deletion protection**: it does not change `creationPolicy: Owner`, prevent direct deletion, or turn ExternalSecret deletion into a safe operation. The child Helm field-ignore rules below are another boundary, not a replacement for omitting chart Secret generation. See [Tailscale networking](tailscale-networking.md).

### Phoenix: encryption keys are persistent state

[Phoenix's ExternalSecret](../../apps/phoenix/externalsecret.yaml) records a prior failure: chart-generated `PHOENIX_SECRET` used `randAlphaNum` on fresh renders, and rotation during a 5.x → 9.x upgrade made stored PXI provider configuration undecryptable. Persisting the key in Infisical prevents chart rendering from becoming an accidental encryption-key rotation.

[Phoenix chart configuration](../../apps/phoenix/application.yaml) therefore sets `auth.createSecret: false` and explicitly limits `auth.secret` to `PHOENIX_SECRET` and `PHOENIX_ADMIN_SECRET`. Leaving the chart's default injection list would also demand `PHOENIX_POSTGRES_PASSWORD`, `PHOENIX_SMTP_PASSWORD`, and `PHOENIX_DEFAULT_ADMIN_INITIAL_PASSWORD`, producing `CreateContainerConfigError` when absent. These are excluded because this deployment uses SQLite, has no SMTP configuration, and explicitly disables authentication. Disabling authentication does not remove the encryption-key requirement.

Preserve the original encryption key alongside encrypted database state when planning upgrades or recovery. Do not replace `PHOENIX_SECRET` merely to resolve a sync error: a healthy pod with a new key does not prove old provider configuration is decryptable. See [Storage and backups](../operations/storage-and-backups.md).

### Radar: token delivery is separate from authorization

[Radar](../../apps/radar/application.yaml) reads `radar-argocd-token`, key `token`, and points its ArgoCD integration at `http://argocd-ha-helm-server.argocd.svc.cluster.local`. The [ArgoCD configuration](../../apps/argocd/ha-upgrade.yaml) enables account `radar` with `apiKey` and grants role `radar` only `applications, get, */*`. ESO delivers the token; it does not mint it or define its ArgoCD permissions. Both the `argocd-ha` parent in [apps/root.yaml](../../apps/root.yaml) and the `argocd-ha-helm` child **auto-sync**: the parent delivers the child Application specification, and the child deploys account/RBAC configuration when merged. There is no separate manual child-sync gate; ArgoCD chart updates require a human-approved merge timed for observing the rollout. Account configuration, token generation, and ESO token delivery are separate concerns: declaring `accounts.radar: apiKey` is not token generation, and refreshing Radar's Secret neither creates the account nor changes its permissions.

Separately, Radar's Kubernetes `rbac.secrets` is now **`true`**, enabling broad cluster-wide Secret reads to discover Helm releases stored as `helm.sh/release.v1` Secrets. This also exposes Secret values to anyone who can reach Radar; its `auth.mode: none` and enabled MCP endpoint make the access boundary security-critical. Do not describe Radar as unable to read Secrets just because its ArgoCD token is get-only. The chart keeps Helm writes, pod exec, port forwarding, self-upgrade, and `viewNodeRuntime` disabled; `crdGroups.all` is not enabled, avoiding the `nodes/proxy` access noted in the manifest. These limits do not remove Secret-read exposure.

The [Radar ingress NetworkPolicy](../../apps/radar/networkpolicy.yaml) admits TCP `9280` to Radar pods only from its specifically labeled Tailscale Ingress proxy pods in `tailscale-operator`; this is a network access boundary, not per-user application authorization. Review actual reachability and tailnet access when changing this integration. After rotation, validate an actual Radar-to-ArgoCD read, not just the ExternalSecret status. See [Radar integration](radar.md).

## Two distinct ArgoCD ownership conflicts

### Parent Application: ESO-defaulted ExternalSecret fields

The repository-directory parent Applications in [apps/root.yaml](../../apps/root.yaml) own the ExternalSecret resources. ESO defaults their `remoteRef` fields to `conversionStrategy: Default`, `decodingStrategy: None`, and `metadataPolicy: None`. These live-only fields can leave the parent `OutOfSync` even when its child Helm Application is synced.

Each of the six secret-consuming parents—Tailscale, Longhorn, Netdata, Radar, Homarr, and Phoenix—ignores exactly these ExternalSecret fields:

```yaml
ignoreDifferences:
  - group: external-secrets.io
    kind: ExternalSecret
    jqPathExpressions:
      - .spec.data[].remoteRef.conversionStrategy
      - .spec.data[].remoteRef.decodingStrategy
      - .spec.data[].remoteRef.metadataPolicy
```

Use `[]` rather than enumerated JSON pointer indexes: new `spec.data` entries must inherit the rule. Include `RespectIgnoreDifferences=true` in the same Application's `syncPolicy.syncOptions`, as all six parents do, so the ignore boundary is respected during synchronization as well as comparison. This is not a reason to ignore all ExternalSecret changes; store references and key mappings remain Git-owned.

### Child Helm Application: ESO-managed Secret data

A separate conflict occurs when a chart manages or tracks a Secret whose data ESO refreshes. [Homarr](../../apps/homarr/application.yaml) protects `db-encryption`, and [Tailscale](../../apps/tailscale-operator/application.yaml) protects `operator-oauth`, with Secret-specific JSON pointers:

```yaml
ignoreDifferences:
  - group: ""
    kind: Secret
    name: db-encryption
    jsonPointers:
      - /data
      - /metadata/annotations
      - /metadata/labels
```

Both child Applications also set `RespectIgnoreDifferences=true`. Parent ExternalSecret ignores do not replace these child Secret rules: they apply to different resources at different reconciliation boundaries. Prefer a chart's supported existing-Secret or disable-secret-creation mechanism; Phoenix's `auth.createSecret: false` explicitly prevents competing chart generation, while Tailscale requires omitting `oauth`. Do not introduce a broad Secret ignore as a substitute for understanding who creates the object.

## Safe changes and focused checks

For a new consumer, add upstream keys under `/<app-name>`, add its scoped store, add a wave-zero ExternalSecret with explicit target/key mappings, configure the chart to consume it, and add parent default-field ignores plus `RespectIgnoreDifferences=true`. Inspect the chart's actual values schema before choosing configuration keys. Follow the [ExternalSecrets integration checklist](../../docs/adding-applications.md#externalsecrets-integration), [Application changes](../workflows/application-changes.md), and [Reconciliation](../architecture/reconciliation.md).

Use these checks without dumping Secret data:

```bash
kubectl get clustersecretstores
kubectl -n phoenix describe externalsecret phoenix-secret
kubectl -n radar describe externalsecret radar-argocd-token
kubectl -n radar get secret radar-argocd-token
argocd app diff radar
argocd app diff radar-helm
mise run validate:gitops
```

Check store authentication and scope first, then remote key spelling, ExternalSecret readiness/events, target Secret existence, chart references, and finally consumer behavior. For drift, distinguish default-field noise on the parent from Secret ownership contention in the Helm child. For Phoenix startup errors, check requested key names before changing key material.

### What chart validation covers

The [GitOps validation script](../../scripts/validate-gitops.sh#L60-L160) scans `apps/**/*.yaml` but selects only `kind: Application` documents with a non-null `spec.source.chart`. It requires an exact chart version and supports HTTP(S) chart repositories and OCI sources, including [Homarr's GHCR source](../../apps/homarr/application.yaml#L12-L18). It uses the destination namespace and the configured Helm release name (falling back to the Application name). It passes `valuesObject` first (or `{}` when absent), then optional inline `values` as a second `--values` file, so inline values win on overlaps in this renderer. Nonempty Helm `valueFiles` or `parameters` are rejected rather than silently ignored. Only the chart render output goes to strict `kubeconform`, with missing schemas ignored.

A valid render can contain Secret references without proving that the Secret or its keys exist. The selector skips the Git-managed, standalone `ClusterSecretStore` and `ExternalSecret` documents. Rendering the ESO chart can include its CRDs, but does not install or run ESO, authenticate to Infisical, reconcile those ExternalSecrets, or materialize their target Secrets. It also cannot check whether a running application adopts refreshed credentials or can still decrypt stored data. Use the runtime checks above; see [Validation gates](../testing/validation-gates.md) and [Troubleshooting](../../docs/troubleshooting.md#externalsecret-causes-parent-app-outofsync).
