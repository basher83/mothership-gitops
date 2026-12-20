---
type: networking-integration
title: Tailscale ingress, egress, DNS, and API access
description: How Tailscale exposes tailnet-only UIs, connects pods to tailnet hosts through DNS, provides secondary Kubernetes API access, and joins CI runners to distinct model gateways. Covers operator ownership, reconciliation, and the separate application, Kubernetes, and cluster-internal authorization boundaries.
tags: [tailscale, networking, dns, gitops, security]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-20T14:00:37.064Z
sources:
  - id: openwiki-source-84f5c24d0ac40db4ba785af6
    resource: repo://.github/workflows/major-review.yml
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-cb5eccfa5885c550d7c54c72
    resource: repo://apps/anthropic-oauth-proxy.yaml
  - id: openwiki-source-271528f7b7aaf4291e465277
    resource: repo://apps/homarr/ingress.yaml
  - id: openwiki-source-c0894b5aef01f3a6f76d0570
    resource: repo://apps/homarr/proxmox-egress.yaml
  - id: openwiki-source-2f12702c993fb7b1d645cce3
    resource: repo://apps/longhorn/minio-egress.yaml
  - id: openwiki-source-2c27f199195c739deb177b51
    resource: repo://apps/radar/application.yaml
  - id: openwiki-source-e7c972b26605fcc74c026229
    resource: repo://apps/radar/ingress.yaml
  - id: openwiki-source-fc3a9fe016d902b929474928
    resource: repo://apps/radar/networkpolicy.yaml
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
  - id: openwiki-source-cde9895204de6d20ca05a9c2
    resource: repo://apps/tailscale-operator/namespace.yaml
  - id: openwiki-source-84d4c5fec7272d14cce2d242
    resource: repo://docs/adding-applications.md
  - id: openwiki-source-090a6fa10cd42ac244e88dbd
    resource: repo://docs/adrs/ADR-001-tailscale-api-server-proxy-deferral.md
  - id: openwiki-source-17ad53d7bfd81cb5903a0b18
    resource: repo://docs/adrs/ADR-002-enable-tailscale-api-server-proxy.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-8889ba2f1aa87f54da837921
    resource: repo://docs/tailscale-networking.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-834565b1458868597c1e31a0
    resource: repo://major-review/README.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
  - id: openwiki-source-b4432958d311f87ee678cc22
    resource: repo://specs/oauth-proxy-boundary-remediation.md
generated: { by: "openwiki/0.9.0", at: "2026-12-20T14:00:37.064Z" }
---

# Tailscale ingress, egress, DNS, and API access

Application networking has two directions: **ingress** gives tailnet users HTTPS access to cluster applications; **egress** lets cluster workloads reach hosts on the tailnet. DNS connects the egress pieces, while NetworkPolicy closes a different boundary: direct access from other cluster pods. The operator's Kubernetes API proxy is a separate administration path, not an application access control.

All web UIs **must use Tailscale Ingress, with no public exposure**. That requirement is not a claim that backend ClusterIPs are inaccessible inside Kubernetes. An application relying on the tailnet as its user-access boundary also needs an explicit internal access policy. These are repository requirements in [AGENTS.md](../../AGENTS.md) and the [networking guide](../../docs/tailscale-networking.md).

This repository owns application-facing manifests. Talos/Omni provisioning, SideroLink, and the Cilium MTU rationale belong to [Omni-Scale](https://github.com/basher83/Omni-Scale), not this page. The platform integration dependency remains mandatory: bootstrap Cilium with `MTU=1450` as specified in the [bootstrap source](../../README.md#deploy); do not omit that override. See also [Workload services](../architecture/workload-services.md) for application structure.

## Operator and reconciliation responsibilities

The [operator Application](../../apps/tailscale-operator/application.yaml) installs the Tailscale Helm chart, currently pinned to `1.106.6`, in `tailscale-operator`. It consumes the precreated `operator-oauth` Secret keys `client_id` and `client_secret`, sets hostname `talos-prod-operator`, and enables authenticated Kubernetes API proxy mode with `apiServerProxyConfig.mode: "true"`. Its automated sync uses prune, self-heal, server-side apply, and `RespectIgnoreDifferences=true`.

The [ExternalSecret](../../apps/tailscale-operator/externalsecret.yaml) materializes `operator-oauth` from `CLIENT_ID` and `CLIENT_SECRET` through the `infisical-tailscale` ClusterSecretStore, with a `1h` refresh interval. It runs at sync wave `0`, before the chart at wave `1`, and uses `creationPolicy: Owner`. Its target template adds `argocd.argoproj.io/sync-options: Prune=false` to protect the ESO-owned Secret from pruning after the chart stops rendering its former same-named Secret.

**Omit the Helm `oauth` block entirely.** The chart has no `oauth.*.existingSecret` support: those credential values are plain strings, and inserting an `existingSecret` map produced a junk chart-owned Secret that raced ESO (#95). With no `oauth` block, the chart mounts the precreated Secret instead. The chart Application also ignores that Secret's `/data`, annotations, and labels, respecting those ignores during sync. These protections complement each other: ignore rules are not a substitute for preventing duplicate Secret rendering or accidental pruning. See the [chart-value trap](../../docs/troubleshooting.md#helm-chart-value-gotchas), [Secrets](secrets.md), and [Reconciliation](../architecture/reconciliation.md).

Proxy pods need privileged networking. The [namespace manifest](../../apps/tailscale-operator/namespace.yaml) therefore sets the Pod Security `enforce`, `audit`, and `warn` labels to `privileged`. A proxy creation error mentioning a baseline PodSecurity violation should lead here before debugging application endpoints.

Git declares Ingress resources, annotated egress Services, and DNS configuration. The operator creates the proxies and nameserver and rewrites egress Service destinations. ArgoCD must preserve those runtime-owned fields rather than continuously trying to restore placeholders.

## Kubernetes API access is a separate path

The authenticated API server proxy is a standing **secondary `kubectl` path**, not application ingress or workload egress. Omni remains the primary Kubernetes access path and authoritative lifecycle plane; the Tailscale proxy supplies independent Kubernetes API access only. A working proxy does not prove application ingress, Omni recovery, or Talos administration works.

[ADR-001](../../docs/adrs/ADR-001-tailscale-api-server-proxy-deferral.md) initially deferred this second path because Omni was working and the added policy and operational complexity had no demonstrated benefit. An Omni certificate-expiry incident beginning on 2026-04-03 blocked the primary `kubectl` path for approximately two days. That fired the deferral's revisit trigger: ADR-002 superseded ADR-001 on 2026-04-04 and accepted a standing secondary path rather than configuring one during an outage.

```mermaid
sequenceDiagram
    participant Admin as Tailnet administrator
    participant Proxy as Authenticated API server proxy
    participant API as Kubernetes API server
    Admin->>Proxy: kubectl using secondary tailnet context
    Note over Admin,Proxy: Live tailnet grant controls access and impersonation
    Proxy->>API: Forward request with delegated Kubernetes identity
    Note over API: Kubernetes RBAC authorizes the identity
    API-->>Admin: API response through proxy
```
*The authenticated API proxy delegates Kubernetes identity under external tailnet policy, with Kubernetes authorization separate from application ingress.*

The ADR names `tailscale configure kubeconfig` as the secondary setup path and `talos-prod-operator.tailfb3ea.ts.net` as its kubeconfig context; normal primary access remains `omnictl kubeconfig`. Select the intended context explicitly when testing the secondary path.

Use [Bootstrap and triage: establish access](../operations/bootstrap-and-triage.md#establish-access-then-inspect-without-mutating) for recovery-access checks and context selection. [ADR-002](../../docs/adrs/ADR-002-enable-tailscale-api-server-proxy.md) defines the accepted API-access boundary. It records a **2026-07-30 live check**, not a current guarantee: an externally managed grant allowed `autogroup:member` to reach `tag:k8s-operator` and impersonate `system:masters`, with a matching Kubernetes ClusterRoleBinding giving those identities cluster-admin. That is intentionally broad and must be revisited before expanding the tailnet population.

Revalidate the live grant, tag ownership, impersonation group, matching Kubernetes binding, and an actual secondary-context API request before relying on recovery access. Record the verification date. The Helm mode alone proves neither the current external policy nor recovery readiness. Do not infer application authorization or internal ClusterIP isolation from this proxy setting.

## CI: join the tailnet, then use the workflow's model route

[Major Review](../workflows/major-review.md) uses a runner-to-tailnet path, not the workload egress path below. Its [workflow](../../.github/workflows/major-review.yml) grants `id-token: write` and connects with `tailscale/github-action` using GitHub OIDC: `oauth-client-id: ${{ secrets.TS_OAUTH_CLIENT_ID }}`, `audience: ${{ secrets.TS_AUDIENCE }}`, and `tags: tag:ci`. The connection step pings `anthropic-oauth-proxy` before running the reviewer. These are the checked-in OAuth client ID and OIDC audience **secret references**, not literal values: the repository does not reveal their resolved values or establish the live tag policy. Verify those externally when diagnosing federation or changing CI access.

```mermaid
sequenceDiagram
    participant Runner as Major Review runner
    participant GitHub as GitHub OIDC
    participant Tailnet as Tailscale
    participant OAuthProxy as OAuth proxy
    participant Anthropic as Anthropic API
    Runner->>GitHub: Request identity token with configured audience
    Runner->>Tailnet: Connect using OIDC and OAuth client ID as tag:ci
    Runner->>OAuthProxy: Ping anthropic-oauth-proxy
    Runner->>OAuthProxy: HTTPS model requests to tailnet hostname
    OAuthProxy->>Anthropic: Forward with proxy-owned credential
    Anthropic-->>Runner: Response through proxy
```
*Major Review authenticates the runner to the tailnet before sending HTTPS model requests to the OAuth proxy.*

The review step sets `ANTHROPIC_BASE_URL=https://anthropic-oauth-proxy.tailfb3ea.ts.net` and `ANTHROPIC_API_KEY=proxy-placeholder`. The placeholder is not a model credential: the proxy replaces client credentials with its own. A failed tailnet connection prevents the normal review and falls through to the workflow's always-run verdict handling, which escalates a missing verdict to a human rather than treating it as safe.

[OpenWiki Update](../../.github/workflows/openwiki-update.yml) uses the same OIDC inputs and `tag:ci`, but pings `agents` and calls `http://agents.tailfb3ea.ts.net/v1` for its provider. It configures `OPENWIKI_PROVIDER=openai-compatible`, `OPENAI_COMPATIBLE_API_KEY="-"`, and `OPENWIKI_OPENAI_COMPATIBLE_USE_RESPONSES_API="true"`; the workflow identifies the model route as OpenAI API via Aperture. This is the agents gateway route, not Major Review's Anthropic OAuth proxy. The `-` value is not Major Review's `proxy-placeholder`, and these workflows do not demonstrate identical downstream model credentials. Do not substitute one endpoint or protocol for the other.

```mermaid
sequenceDiagram
    participant WikiRunner as OpenWiki runner
    participant GitHub as GitHub OIDC
    participant Tailnet as Tailscale
    participant Agents as Agents gateway
    WikiRunner->>GitHub: Request identity token with configured audience
    WikiRunner->>Tailnet: Connect using OIDC and OAuth client ID as tag:ci
    WikiRunner->>Agents: Ping agents
    WikiRunner->>Agents: HTTP OpenAI-compatible Responses requests
    Agents-->>WikiRunner: Model responses
```
*OpenWiki joins the same CI tailnet but calls the agents gateway over the workflow's configured HTTP route, separately from Major Review's HTTPS OAuth-proxy route.*

These GitHub OIDC inputs are separate from the in-cluster `operator-oauth` Secret's `client_id` and `client_secret`. Neither CI workflow configures a Kubernetes kubeconfig or uses the operator's API server proxy for these model calls. A CI tailnet connection is not a Kubernetes administration grant, and a successful ping is not proof of HTTPS, model access, or the live ACL's intended scope.

The OAuth proxy's workload manifests are owned by `tailnet-microservices/k8s`, reached through this repository's [Application](../../apps/anthropic-oauth-proxy.yaml). Its [authorization-boundary record dated 2026-07-30](../../specs/oauth-proxy-boundary-remediation.md) remains **planned**, not proof of deployed isolation: tailnet membership is the intended main-proxy boundary, while kubeconfig and RBAC through port-forwarding are the intended admin boundary. The record identifies ordinary-pod ClusterIP bypasses of both boundaries; do not assume Radar's policy below also protects this external workload or that the planned fixes have shipped.

## Ingress: tailnet HTTPS to a backend Service

```mermaid
sequenceDiagram
    participant Browser as Tailnet browser
    participant Magic as MagicDNS
    participant Proxy as Tailscale ingress proxy
    participant Service as Backend Service
    participant App as Application pod
    Browser->>Magic: Resolve application tailnet hostname
    Magic-->>Browser: Tailnet address
    Browser->>Proxy: HTTPS on port 443
    Note over Proxy: Automatic TLS terminates here
    Proxy->>Service: Forward to configured backend port
    Service->>App: Route request
    App-->>Browser: Response through proxy
```
*Ingress TLS terminates at the Tailscale proxy, which forwards to the configured backend Service port.*

The ingress path uses tailnet name resolution and automatic TLS, independently of the CoreDNS forwarding used by cluster workloads below.

The [Homarr Ingress](../../apps/homarr/ingress.yaml) is a compact reference: `ingressClassName: tailscale`, TLS host `homarr`, and `defaultBackend` pointing at `homarr-helm:7575`. Tailscale Ingress serves HTTPS on port 443 even though the backend listens on a different port. Initial access can be slow while the certificate provisions.

Do not replace this with `tailscale.com/expose` on a Service for browser UIs. Service annotation exposure forwards the backend port rather than providing the same HTTPS-on-443 pattern; some charts also fail to propagate Service annotation values. These failure modes are documented in [troubleshooting](../../docs/troubleshooting.md#tailscale-service-exposure-uses-backend-port).

## Tailnet exposure is not ClusterIP isolation

[Radar](radar.md) makes the security distinction concrete: its [Helm values](../../apps/radar/application.yaml) use `auth.mode: none`, enable MCP, and expose a ClusterIP Service on `9280`. Its [Ingress](../../apps/radar/ingress.yaml) routes both UI and MCP traffic to that Service. An ordinary pod calling the backend directly would avoid the tailnet ingress path unless a separate control blocks it.

Radar also allows `radar.tailfb3ea.ts.net` in `allowedHosts`: Tailscale Ingress preserves the incoming tailnet Host header, and Radar's unauthenticated mode rejects unknown hosts with HTTP 403. This host-header check is necessary for working ingress, but is not a substitute for user authentication or NetworkPolicy.

The [Radar NetworkPolicy](../../apps/radar/networkpolicy.yaml) selects pods with both `app.kubernetes.io/name: radar` and `app.kubernetes.io/instance: radar`. It permits ingress on TCP `9280` from this single combined peer:

```yaml
- namespaceSelector:
    matchLabels:
      kubernetes.io/metadata.name: tailscale-operator
  podSelector:
    matchLabels:
      tailscale.com/managed: "true"
      tailscale.com/parent-resource: radar
      tailscale.com/parent-resource-ns: radar
      tailscale.com/parent-resource-type: ingress
```

The namespace selector and pod selector must remain **in the same `from` item**: they are an AND, not two alternative sources. Splitting them into separate items broadens access. The four proxy labels tie access to Radar's managed ingress proxy, not every pod in the operator namespace.

Do not use the operator-generated `app` UUID as a committed policy identity. Revalidate these stable parent-resource labels on a live proxy after operator upgrades, especially before copying this policy to another application. This policy is ingress-only; it is not an outbound restriction. Also review other policies selecting the same workload before treating the allowance as exclusive, because Kubernetes policy allowances are additive.

## Egress: proxy a tailnet host and preserve its hostname

The egress pattern combines an annotated Service, the Tailscale nameserver, and CoreDNS forwarding. [Homarr's Services](../../apps/homarr/proxmox-egress.yaml) target `foxtrot`, `alpha`, and `lloyd` under `tailfb3ea.ts.net`. [Longhorn's Service](../../apps/longhorn/minio-egress.yaml) targets `truenas-scale.tailfb3ea.ts.net` for the MinIO S3 API used by backups; see [Storage and backups](../operations/storage-and-backups.md).

A declaration starts with an intentionally nonfunctional destination:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: proxmox-foxtrot
  namespace: homarr
  annotations:
    tailscale.com/tailnet-fqdn: foxtrot.tailfb3ea.ts.net
spec:
  type: ExternalName
  externalName: placeholder
```

The operator rewrites `spec.externalName` to its managed destination. The owning **directory Applications** `homarr` and `longhorn` in [apps/root.yaml](../../apps/root.yaml) ignore `/spec/externalName` on Services and enable `RespectIgnoreDifferences=true`. These are not the nested `homarr-helm` or `longhorn-helm` Applications: put the drift exception on the Application that actually reconciles the egress Service.

```mermaid
sequenceDiagram
    participant Pod as Cluster workload
    participant Core as CoreDNS
    participant Nameserver as Tailscale nameserver
    participant Egress as Operator egress proxy
    participant Host as Tailnet host
    Pod->>Core: Resolve foxtrot.tailfb3ea.ts.net
    Core->>Nameserver: Forward matching tailnet DNS query
    Nameserver-->>Core: Egress proxy address
    Core-->>Pod: DNS answer
    Pod->>Egress: HTTPS using original FQDN
    Egress->>Host: Forward over tailnet
    Host-->>Pod: Response through proxy
```
*Workload DNS resolution selects the managed egress path to the tailnet host.*

The workload uses the real tailnet FQDN while DNS directs it through the managed egress path. Keeping `https://foxtrot.tailfb3ea.ts.net` preserves SNI for valid TLS with Tailscale Serve; changing clients to a Kubernetes Service alias is not the documented TLS pattern.

## DNS state and CoreDNS persistence

The [DNSConfig](../../apps/tailscale-operator/dnsconfig.yaml), `ts-dns`, declares a nameserver using `tailscale/k8s-nameserver:unstable`. The checked-in [CoreDNS ConfigMap](../../apps/tailscale-operator/coredns/configmap.yaml) forwards both `ts.net:53` and `tailfb3ea.ts.net:53` to `10.108.67.5`, with `cache 30`. The ordinary root server block retains Kubernetes service discovery and forwarding through `/etc/resolv.conf`.

**The forwarding IP is lifecycle-dependent, not an immutable constant.** If `DNSConfig` is recreated, the nameserver Service's ClusterIP can change. Revalidate it before trusting the checked-in target:

```bash
kubectl get svc nameserver -n tailscale-operator -o jsonpath='{.spec.clusterIP}'
```

If it differs, update both forwarding blocks in Git. Restoring the old ConfigMap faithfully will not repair a stale IP.

Talos lifecycle events can overwrite CoreDNS configuration. The [coredns-tailscale Application](../../apps/tailscale-operator/coredns-patch.yaml) manages the ConfigMap in `kube-system` with server-side apply and **self-heal enabled, prune disabled**. Self-heal restores the declared configuration after overwrite; disabling prune avoids deleting the ConfigMap when the application is removed. Do not enable prune as a routine cleanup change.

## Focused validation and failure isolation

Use these checks when introducing an ingress, adding an egress host, or upgrading the operator. They are operational acceptance checks, not evidence that the live cluster has already passed them.

| Check | Expected boundary or behavior |
| --- | --- |
| Access the UI by its tailnet hostname | HTTPS on 443 reaches the configured backend; allow time for initial TLS provisioning. |
| Render the operator chart before upgrading | No chart-owned `operator-oauth` Secret is emitted, the deployment mounts the precreated Secret, and the ESO target retains `Prune=false`. |
| Inspect operator proxy creation failures | PodSecurity labels permit privileged proxy networking. |
| Radar returns HTTP 403 through ingress | The preserved Host matches `allowedHosts`; do not disable network isolation to fix a host-header rejection. |
| Validate secondary Kubernetes API access | Dated live evidence covers external grants, impersonation/RBAC, and a working secondary context, not just the Helm mode. |
| Inspect an egress Service after reconciliation | `externalName` is operator-populated rather than `placeholder`, without ArgoCD fighting the mutation. |
| Resolve the real target FQDN from a workload pod | CoreDNS forwards tailnet queries to the current nameserver IP. |
| Connect using the real HTTPS FQDN | Connectivity and SNI both work, not just DNS resolution. |
| After DNSConfig recreation | The live nameserver ClusterIP matches both checked-in forwarders. |
| After an operator upgrade | Radar proxy labels still match the combined namespace/pod selector. |
| Test Radar through ingress and from an ordinary cluster pod | The tailnet path succeeds while direct backend access from the ordinary pod is denied. |

The repository's [GitOps validator](../../scripts/validate-gitops.sh) selects local Applications with `spec.source.chart`, renders exact-pinned Helm charts, and schema-checks their output with kubeconform, allowing missing schemas. It does **not traverse external Kustomize sources**, including `tailnet-microservices/k8s` behind the OAuth-proxy Application. A green chart render therefore does not validate that external workload's network controls. Nor does rendering prove live tailnet DNS, ACL enforcement, operator-generated labels, TLS, or NetworkPolicy connectivity. In particular, the `1.106.6` chart pin does not prove live Radar proxy-label compatibility. Use [Validation gates](../testing/validation-gates.md), [Bootstrap and triage](../operations/bootstrap-and-triage.md), and the [source networking guide](../../docs/tailscale-networking.md) alongside these focused checks.
