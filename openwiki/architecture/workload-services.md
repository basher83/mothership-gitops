---
type: workload-contracts
title: Stateful workloads and observability services
description: Configuration ownership, persistent state, secrets, network dependencies, and upgrade hazards for Homarr, Netdata, Phoenix, and the externally owned Anthropic OAuth proxy. Separates committed configuration from historical observations and planned cross-repository authorization controls.
tags: [architecture, workloads, observability, secrets, llm, gitops]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-84f5c24d0ac40db4ba785af6
    resource: repo://.github/workflows/major-review.yml
  - id: openwiki-source-cb5eccfa5885c550d7c54c72
    resource: repo://apps/anthropic-oauth-proxy.yaml
  - id: openwiki-source-9c995ad348bebe925b4f6eb6
    resource: repo://apps/homarr/application.yaml
  - id: openwiki-source-c73149c21a982a90d94e73bf
    resource: repo://apps/homarr/externalsecret.yaml
  - id: openwiki-source-271528f7b7aaf4291e465277
    resource: repo://apps/homarr/ingress.yaml
  - id: openwiki-source-c0894b5aef01f3a6f76d0570
    resource: repo://apps/homarr/proxmox-egress.yaml
  - id: openwiki-source-9f5d6d8c1290857654ba2949
    resource: repo://apps/longhorn/recurringjobs.yaml
  - id: openwiki-source-0e8d661c9fdd6bf2f78501e0
    resource: repo://apps/longhorn/storageclasses.yaml
  - id: openwiki-source-91ebca0dfdbe22c520b46e7b
    resource: repo://apps/netdata/application.yaml
  - id: openwiki-source-155e3309abd363b4e5146cae
    resource: repo://apps/netdata/externalsecret.yaml
  - id: openwiki-source-a8f99f630fa431955a7cfc5a
    resource: repo://apps/netdata/ingress.yaml
  - id: openwiki-source-d79ebd0d118d70abd0f9ffe5
    resource: repo://apps/phoenix/application.yaml
  - id: openwiki-source-475210d1643a07a702c646d9
    resource: repo://apps/phoenix/externalsecret.yaml
  - id: openwiki-source-3ec78f4921cad55127c1cf49
    resource: repo://apps/phoenix/ingress.yaml
  - id: openwiki-source-2c27f199195c739deb177b51
    resource: repo://apps/radar/application.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-a6b37dd33dd7684e105183b7
    resource: repo://docs/backup-storage.md
  - id: openwiki-source-f397f898c66f9099f680efde
    resource: repo://docs/incidents/2026-08-27-phoenix-experiment-timeouts.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-834565b1458868597c1e31a0
    resource: repo://major-review/README.md
  - id: openwiki-source-b212fa82bdf1e1c59521c717
    resource: repo://major-review/src/eval/phoenix.ts
  - id: openwiki-source-54a2ad3fa32396c804a46de3
    resource: repo://major-review/src/eval/run.ts
  - id: openwiki-source-ec0d593473c26b308decfb01
    resource: repo://major-review/src/eval/tracing.ts
  - id: openwiki-source-bdf289dc020d95d08d424f16
    resource: repo://major-review/src/paths.ts
  - id: openwiki-source-75e81656e835ea48d347564b
    resource: repo://major-review/tracing-plugin/bin/hook.sh
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
  - id: openwiki-source-b4432958d311f87ee678cc22
    resource: repo://specs/oauth-proxy-boundary-remediation.md
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Stateful workloads and observability services

These workloads depend on more than Helm revisions: persistent state, ESO-managed keys, and Tailscale routes all affect safe changes. The root Application discovers the local workload Applications and the standalone proxy Application under `apps/`. [Root sync waves](../../apps/root.yaml) put External Secrets, the Tailscale operator, and Longhorn ahead of Netdata (wave 6), Homarr (7), the proxy Application (8), and Phoenix (9). Homarr, Netdata, and Phoenix use automated sync with prune and self-heal; for them, merging the Git change is promotion. Wave 8 orders the proxy **Application object**; it does not promote the external workload or prove it is reachable for Phoenix. See [reconciliation](reconciliation.md) and [application changes](../workflows/application-changes.md) for the broader workflow.

## Configuration owners and entrypoints

| Workload | Responsibility and configuration owner | Declared access path |
|---|---|---|
| Homarr | Homelab dashboard; local Helm Application, ESO encryption key, and Proxmox egress Services | Tailscale hostname `homarr` → `homarr-helm:7575` |
| Netdata | Cluster monitoring; local Helm values control claiming and collectors | Tailscale hostname `netdata` → `netdata:19999` |
| Phoenix | LLM observability and evaluation backend; local Helm values, stable ESO keys, SQLite state | `phoenix` → `phoenix-helm-svc:6006` for UI/HTTP OTLP; `phoenix-otlp` → port `4317` for gRPC OTLP |
| Anthropic OAuth proxy | Credential-backed model access; runtime manifests and handlers belong to `tailnet-microservices`, local Application owns promotion | CI uses the tailnet HTTPS hostname; Phoenix's stored provider configuration is documented as using an in-cluster route |

Tailscale Ingress establishes a frontend route, **not proof that ordinary cluster pods cannot reach its backend**. Proxy isolation is planned cross-repository work, described below. Keep Radar's detailed access and RBAC contract on the [Radar integration page](../integrations/radar.md).

Homarr's Application uses GHCR OCI (`ghcr.io/homarr-labs/charts`, chart `homarr`), currently at chart revision `8.46.0`. Its source comment records that the old HTTP index returned 404 from 2026-12-05 and that the GHCR **8.44.0** archive was byte-identical. That historical comparison explains the distribution change; it does not establish anything about later application images or database changes. Phoenix uses Docker Hub OCI (`registry-1.docker.io/arizephoenix`, chart `phoenix-helm`), currently at chart revision `15.0.2`.

These are **chart revisions**, not application versions or proof of deployed runtime behavior. Netdata explicitly selects image tag `stable`; Phoenix does not override its image tag in the Application. Recheck rendered resources and the running image for release-specific behavior. The local validator uses `--repo` for HTTP(S) chart sources and builds `oci://` chart references for Homarr and Phoenix.

Sources: [Homarr Application](../../apps/homarr/application.yaml), [Homarr Ingress](../../apps/homarr/ingress.yaml), [Netdata Application](../../apps/netdata/application.yaml), [Netdata Ingress](../../apps/netdata/ingress.yaml), [Phoenix Application](../../apps/phoenix/application.yaml), [Phoenix Ingresses](../../apps/phoenix/ingress.yaml), [proxy Application](../../apps/anthropic-oauth-proxy.yaml), [render validator](../../scripts/validate-gitops.sh).

## Homarr: preserve the database and its encryption identity

Homarr stores its database on a **1 GiB Longhorn ReadWriteOnce volume**, configured under `persistence.homarrDatabase`—not `persistence.database`. Its `strategyType: Recreate` avoids overlapping old and new pods competing for RWO volume placement during upgrades. Treat rollout interruption as intentional rather than replacing this with a rolling strategy to chase availability.

The `homarr-db-encryption` ExternalSecret reads `HOMARR_DB_KEY` through `infisical-homarr` and creates `db-encryption` with key `db-encryption-key`. It refreshes hourly at sync wave 0, before the nested Helm Application at wave 1. The Helm Application ignores that Secret's data, annotations, and labels and enables `RespectIgnoreDifferences=true`, preserving ESO's ownership instead of fighting it during reconciliation. Preserve the database and its encryption key as a coupled recovery concern; the database PVC alone does not describe its encryption identity.

Proxmox integration also has an explicit network dependency. Three Services in namespace `homarr`—`proxmox-foxtrot`, `proxmox-alpha`, and `proxmox-lloyd`—declare Tailscale egress targets `foxtrot.tailfb3ea.ts.net`, `alpha.tailfb3ea.ts.net`, and `lloyd.tailfb3ea.ts.net`. Each is an `ExternalName` Service with `externalName: placeholder` and a `tailscale.com/tailnet-fqdn` annotation: this is an operator-mediated egress contract, not a literal upstream hostname to copy into a replacement DNS configuration. The manifests establish reachability targets, not Proxmox API credentials or Homarr's saved integration settings.

```mermaid
flowchart LR
    ESO["External Secrets Operator"] -->|"db-encryption"| Homarr["Homarr dashboard"]
    Homarr --> HDB["Longhorn RWO database"]
    Homarr --> Egress["Tailscale egress Services"]
    Egress --> Proxmox["Proxmox APIs on foxtrot, alpha and lloyd"]
    ESO -->|"netdata-claiming"| Netdata["Netdata parent and child"]
    State["Netdata k8sState collectors"] --> CoreDNS["CoreDNS metrics endpoint"]
```
*Homarr depends on both database identity and tailnet API routing; Netdata's claiming credentials and CoreDNS collector endpoint are separate monitoring dependencies.*

Sources: [Homarr values](../../apps/homarr/application.yaml), [encryption Secret](../../apps/homarr/externalsecret.yaml), [Proxmox egress](../../apps/homarr/proxmox-egress.yaml), [Netdata values](../../apps/netdata/application.yaml), [claiming Secret](../../apps/netdata/externalsecret.yaml). See [Tailscale networking](../integrations/tailscale-networking.md) and [secrets](../integrations/secrets.md).

## Netdata: claiming and collection are separate contracts

Both `parent` and `child` enable claiming, leave chart `token` and `rooms` values empty, and load `netdata-claiming` through `envFrom`. The actual ExternalSecret mapping is authoritative:

| Infisical key through `infisical-netdata` | Kubernetes environment key |
|---|---|
| `CLAIMING_TOKEN` | `NETDATA_CLAIM_TOKEN` |
| `CLAIMING_ROOM` | `NETDATA_CLAIM_ROOMS` |

Do not infer remote key names from the older shorthand in the file comment. The Secret refreshes hourly and precedes the Helm Application by sync wave. Claiming changes must preserve both the parent and child injection paths.

The `k8sState` Go collector configuration sets `default_run: no` and explicitly enables `k8s_state` and `coredns`. The CoreDNS job scrapes `http://kube-dns.kube-system.svc.cluster.local:9153/metrics`. A collector change therefore needs validation against that cluster Service endpoint, not only a healthy Netdata UI. Chart pinning does not itself constitute an immutable image pin.

### Child-only DEM disablement is a full configuration override

`child.configs.netdata.data` replaces the chart's entire child `netdata.conf` string; it is not a merged fragment. The committed override preserves `[db] mode = ram`, `[web] bind to = localhost:19999`, `[health] enabled = no`, and `[ml] enabled = no`, then adds `[plugins] dem = no`. This disables the unused Digital Experience Monitoring plugin **only on children** to stop its “zero enabled providers” exit/respawn loop (#134); the troubleshooting record says parent and `k8s-state` pods are unaffected.

The comment identifies the copied defaults as coming from chart `3.7.183`, while the Application now pins `3.7.185`. On every chart bump, compare the new chart's `child.configs.netdata.data` defaults with this complete replacement and preserve intentional settings. A successful render alone cannot prove the copied defaults still match upstream.

**Netdata telemetry is not automatically Radar telemetry.** Radar's scheduling capacity uses allocatable resources and requests; live usage needs the Kubernetes Metrics API and permissions, and PromQL needs a separate Prometheus-compatible endpoint. Radar commits `rbac.metrics: true`. The **2026-12-11** troubleshooting check still found no `metrics.k8s.io` APIService and no Prometheus or VictoriaMetrics workload. That is a dated observation, not proof of today's live state: metrics-server installation and validation remain separate from Netdata health and child DEM configuration. Missing samples are unknown, not zero. See [Radar](../integrations/radar.md) for its access, RBAC, and telemetry contract.

Sources: [Netdata values](../../apps/netdata/application.yaml), [claiming mapping](../../apps/netdata/externalsecret.yaml), [DEM troubleshooting](../../docs/troubleshooting.md#netdata-child-dem-plugin-restarts-every-10-seconds), [Radar values](../../apps/radar/application.yaml), [telemetry troubleshooting](../../docs/troubleshooting.md#radar-shows-no-cpu-or-memory-samples-while-netdata-is-healthy).

## Phoenix: SQLite state and stable provider encryption

Phoenix disables PostgreSQL and uses SQLite with a **10 GiB Longhorn RWO volume**. It uses `deployment.strategy.type: Recreate` and explicitly sets `rollingUpdate: null`. Both matter: under ServerSideApply, setting only `type` can leave stale `rollingUpdate` subfields behind, causing Kubernetes to reject the Deployment. Inspect the rendered strategy on upgrades rather than assuming chart value names are interchangeable with Homarr's. The current values also enable `securityContext.pod.enabled` for the nonroot image (UID `65532`); preserve this chart-specific setting when reviewing pod and volume permissions.

Phoenix is a ClusterIP backend with built-in ingress disabled. Local Tailscale Ingresses route UI/HTTP OTLP and gRPC OTLP as shown above. `auth.enableAuth: false` is explicit because chart versions starting at 9.x default authentication on. The declared rationale is Tailscale-only access and frictionless OTLP ingestion; this is not evidence of a NetworkPolicy preventing direct cluster access.

### Secret injection is part of chart compatibility

`phoenix-secret` is ESO-owned, refreshed hourly through `infisical-phoenix`, with `PHOENIX_SECRET` and `PHOENIX_ADMIN_SECRET`. The chart must keep:

- `auth.createSecret: false`, so a fresh chart render does not generate a different encryption key.
- `auth.secret` restricted to those two keys. Chart defaults also request `PHOENIX_POSTGRES_PASSWORD`, `PHOENIX_SMTP_PASSWORD`, and `PHOENIX_DEFAULT_ADMIN_INITIAL_PASSWORD`. Those unused keys are absent here; retaining their default references causes `CreateContainerConfigError`.

`PHOENIX_SECRET` protects stored provider configuration even with authentication disabled. The source records that chart-generated key rotation during the 5.x → 9.x upgrade made the stored PXI provider configuration undecryptable. Do not treat this key as disposable merely because users do not log in.

PXI remains enabled. The Application comments describe it using Phoenix's **stored provider configuration** to reach the in-cluster Anthropic OAuth proxy. The local manifests declare neither the provider endpoint nor its credentials; the comment documents the route but does not verify the current stored configuration. `allowExternalResources` remains at the chart default, `true`, including PXI web search. Comments record healthy pod egress on 2026-06-12 after a Cilium MTU issue; do not recycle the earlier missing-egress hypothesis as a current diagnosis.

```mermaid
flowchart LR
    Clients["Tailnet UI and telemetry clients"] --> Ingress["Local Tailscale Ingresses"]
    Ingress --> Phoenix["Phoenix UI, OTLP, PXI and experiments"]
    ESO["ESO-managed phoenix-secret"] --> Phoenix
    Phoenix --> DB["SQLite on Longhorn RWO"]
    Phoenix --> PXI["PXI assistant"]
    PXI -->|"uses stored provider configuration"| DB
    PXI -. "documented in-cluster provider route" .-> Proxy["Anthropic OAuth proxy"]
    External["tailnet-microservices"] -. "owns manifests and handlers" .-> Proxy
    Proxy --> Upstream["Anthropic upstream"]
    Proxy -. "request spans observed in incident" .-> Phoenix
```
*The local Secret protects stored provider configuration. The PXI route is documented in the manifest comments, not verified live; the span path was observed during the incident.*

Sources: [Phoenix values](../../apps/phoenix/application.yaml), [Secret rationale](../../apps/phoenix/externalsecret.yaml), [Ingresses](../../apps/phoenix/ingress.yaml), [streaming incident](../../docs/incidents/2026-08-27-phoenix-experiment-timeouts.md).

## Persistent state: backup and migration readiness

### Backup assignment is not backup completion

The backup runbook assigns **Phoenix data to `critical`** and **OAuth credentials to `important`**. These are post-rebuild volume-labeling assignments, not a claim that the applications have switched StorageClasses:

| State | Documented PVC | Runbook tier |
|---|---|---|
| Homarr database | `homarr/homarr-database` | `critical` |
| Phoenix SQLite | `phoenix/phoenix-helm-data-pvc` | `critical` |
| Proxy OAuth credentials | `anthropic-oauth-proxy/anthropic-oauth-credentials` | `important` |
| Netdata database, alarms, collector state | `netdata-parent-database`, `netdata-parent-alarms`, `netdata-k8s-state-varlib` in `netdata` | `standard` |

Homarr and Phoenix still select plain `longhorn` in their committed values; that class supplies **no automatic backup assignment**. The proxy's PVC definition is owned by the external repository, not this Application wrapper. After a rebuild, resolve each PVC's volume name and label the **Longhorn volume**, not the PVC, with `recurring-job-group.longhorn.io/<tier>=enabled` as the runbook directs.

For new volumes, tiered StorageClasses select the `backup-<tier>` group through `recurringJobSelector` with `isGroup: true`. Each RecurringJob includes both `<tier>` and `backup-<tier>` groups so manual labels and class-selected volumes reach the same schedule without duplicate backups. `critical` runs every four hours and retains 42 backups; `important` runs daily at 02:00 and retains 14; `standard` runs weekly and retains four. Verify the volume's group label **and advancing `status.lastBackupAt` after the next scheduled run**. A mapping table or StorageClass name alone is not completed-backup evidence.

Sources: [backup runbook](../../docs/backup-storage.md), [recurring jobs](../../apps/longhorn/recurringjobs.yaml), [tiered StorageClasses](../../apps/longhorn/storageclasses.yaml), [Homarr storage selection](../../apps/homarr/application.yaml), [Phoenix storage selection](../../apps/phoenix/application.yaml). Operational procedures belong in [storage and backups](../operations/storage-and-backups.md).

### Migration rollback is a data operation

Before an upgrade that migrates the on-disk schema, take a Longhorn snapshot and verify `status.readyToUse`. Reverting a chart revision **does not reverse the SQLite migration**: rollback requires reverting the bump **and restoring the volume**. A documented backup tier does not waive the pre-upgrade snapshot requirement.

The runbook accepts a running-pod snapshot as crash-consistent for SQLite. Snapshot objects are not ArgoCD-managed; record them and clean them up after the upgraded version has proved stable. It records these historical recovery points:

| Recorded snapshot | State | Retention milestone |
|---|---|---|
| `phoenix-pre-v22-20261130` | Phoenix data | Phoenix 22 stable |
| `pre-upgrade-20261207-358661b2` | Phoenix data | Talos 1.14.7 / K8s 1.36.2 roll stable |
| `pre-upgrade-20261207-f2cc3a43` | Proxy OAuth credentials | Same infrastructure roll stable |
| `phoenix-pre-v23-20261219` | Phoenix data | Phoenix 23 stable |

The runbook records completed off-cluster Longhorn backups with the same names for both December 7 snapshots and the December 19 pre-v23 snapshot. These are **discrete historical records**, not proof of present snapshot readiness, restorability, automatic backup enrollment, current backup completion, or a present restore test. Deleting a snapshot does not delete its off-cluster backup; unwanted backups require separate `backups.longhorn.io` cleanup.

Major Review runs in CI and cannot confirm snapshot or completed-backup availability; data-migrating majors require operator escalation and a snapshot before merging. Follow the [pre-upgrade snapshot procedure](../../docs/backup-storage.md#pre-upgrade-snapshots).

## Proxy ownership and authorization: planned remediation, not deployed controls

The local `anthropic-oauth-proxy` Application tracks `https://github.com/basher83/tailnet-microservices.git`, branch `main`, path `k8s`, and deploys into namespace `anthropic-oauth-proxy`. It has **no automated sync**. Manual sync promotes the external source; neither a merge to its `main` nor reconciliation of the local Application wrapper replaces that step. The [architecture notes](../../docs/architecture.md#L34-L44) explain the gate: bot tag bumps can skip CI, and the source manifests job does not block deployment. This repository owns the ArgoCD gate and cluster validation, not the proxy's Kubernetes resources or Rust handlers.

Keep three evidence classes separate:

| Evidence class | What the boundary specification establishes |
|---|---|
| Source findings | At the assessed source revisions, main and admin HTTP surfaces lacked application credentials and were exposed through Services. Admin operations included OAuth completion and account deletion. This is not a fresh cluster inspection. |
| Live observations recorded in the 2026-07-30 specification | The assessment found a wildcard tailnet grant, shared proxy device tag `tag:k8s`, operator tag `tag:k8s-operator`, and ordinary-pod routing to both ClusterIPs. These observations must be rechecked before rollout. |
| Proposed controls—**not implemented by the specification** | Remove the admin Service, bind admin to pod loopback if port-forward tests succeed, and restrict main port 8080 by NetworkPolicy to the actual Tailscale ingress proxy and proven-required probes. |

The selected authorization model allows broad tailnet membership on the main proxy and kubeconfig/RBAC-authorized port-forward on admin. Ordinary Kubernetes pods are not authorized callers of either. A tailnet tag is not a Kubernetes NetworkPolicy selector; implementation must discover the actual ingress proxy namespace and stable pod labels.

This creates a review-critical coupling: Phoenix currently describes an **in-cluster** provider route, while the planned policy denies ordinary workloads that direct route. Reconcile the stored Phoenix endpoint with the chosen authorization path before promotion; neither this page nor the specification grants Phoenix a new bypass exception.

Required rollout checks include a successful tailnet request, an ordinary-pod connection denied to main, no rendered admin Service or Tailscale admin exposure, ordinary-pod admin denial, working RBAC-authorized port-forward, and healthy probes. Source render assertions must pass before manual promotion. A green ArgoCD sync does not close the security findings. If ingress selectors fail, roll back through source/Git and ArgoCD; do not recreate an admin Service as a workaround. A rollback reopens the affected finding.

Source: [boundary remediation specification](../../specs/oauth-proxy-boundary-remediation.md), [local promotion gate](../../apps/anthropic-oauth-proxy.yaml).

## Review automation depends on the proxy; local evaluation depends on Phoenix

The **Major Review workflow is a tailnet caller of the externally promoted proxy**, not a separate model-credential owner. The GitHub runner joins the tailnet with `tag:ci` using `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE`, pings `anthropic-oauth-proxy`, and calls `https://anthropic-oauth-proxy.tailfb3ea.ts.net` through `ANTHROPIC_BASE_URL`. `ANTHROPIC_API_KEY: proxy-placeholder` is not a model secret: the proxy strips client credentials and injects its own Claude Max credential. Proxy reachability is therefore a review dependency as well as a Phoenix provider dependency, despite the two callers using different documented routes. A failed connection or review escalates rather than authorizing a merge. This review path does not remove the external Application's manual promotion gate. See [Major Review](../workflows/major-review.md) for review mechanics.

The **local eval is a Phoenix data producer**, using the same reviewer against recorded cases. It writes the `major-review-cases` dataset (selection-specific names for partial runs), an experiment with evaluator results, and local reports. Its tracing plugin forwards session hooks to the Arize harness, which sends traces to project `major-review-eval`; session annotations named `major_review_eval` connect case, run and outcome. The annotation label is the case (or probe subject), and metadata includes the run kind and stamp, repository `basher83/mothership-gitops`, the eval repository's `git rev-parse HEAD` commit, and, for reviews, the model reported by the SDK when available—not merely the requested `--model`. This commit identifies the eval build, not the chart's upstream commit; older annotations may contain only stamp and outcome. The workflow does not load this tracing plugin, so these eval traces must not be assumed to cover CI reviews. `--dry-run-tracing` suppresses trace sending, not the dataset and experiment API writes.

The eval API client takes `PHOENIX_ENDPOINT` (or `PHOENIX_COLLECTOR_ENDPOINT`) and `PHOENIX_API_KEY` from the environment, falling back to the read-only `~/.arize/harness/config.json` entry for `claude-code`. It only reuses a harness key for that harness's endpoint and fails if no endpoint is available. This lets API records and harness traces share a server without hard-coding the cluster hostname; it does not prove that arbitrary environment overrides match the harness's trace destination. These client credentials are distinct from the workload's encryption keys in `phoenix-secret`. See [Major Review evaluation](../testing/major-review-evaluation.md) for setup, scoring and trace diagnostics.

```mermaid
flowchart LR
    CI["Major Review GitHub runner"] -->|"tag:ci tailnet HTTPS"| Proxy["Externally owned OAuth proxy"]
    SourceRepo["tailnet-microservices main"] -->|"k8s source"| Promotion["Manual ArgoCD sync"]
    Promotion -->|"promotes external manifests"| Proxy
    Proxy -->|"proxy-owned credential"| Anthropic["Anthropic upstream"]
    Eval["Local Major Review eval"] -->|"dataset and experiment APIs"| Phoenix["Configured Phoenix server"]
    Eval -->|"session hook plugin"| Harness["Arize harness"]
    Harness -->|"session traces"| TraceServer["Phoenix server configured in the harness"]
    Eval -->|"session annotations and trace lookup"| Phoenix
```
*CI uses the manually promoted proxy. Local eval API calls and harness traces can share a Phoenix server, but the eval's API endpoint can be overridden independently.*

Sources: [workflow caller](../../.github/workflows/major-review.yml), [eval runner](../../major-review/src/eval/run.ts), [Phoenix client](../../major-review/src/eval/phoenix.ts), [repository provenance](../../major-review/src/paths.ts), [tracing setup](../../major-review/src/eval/tracing.ts), [hook forwarding](../../major-review/tracing-plugin/bin/hook.sh), [reviewer/eval guide](../../major-review/README.md).

## Diagnose experiment timeouts at the stream boundary

The **2026-08-27 incident** diagnosed Phoenix **20.4.0**, not every future version. Its server-side experiment runner applied a 120-second wall-clock deadline around consumption of the complete model stream. After the initial attempt and three retries it persisted a terminal timeout without partial output or token usage. Manual Playground requests could complete beyond 120 seconds because they were not subject to that server-side experiment deadline.

Start by checking cadence:

```bash
kubectl -n phoenix logs deploy/phoenix-helm --since=24h \
  | rg 'TaskWorkItem .* timed out|circuit breaker'
```

Correlate three surfaces: experiment results, Playground `ChatCompletion` spans, and `proxy_request` spans in Phoenix's `anthropic-oauth-proxy` project. The deployed proxy's `request completed` logs and spans ended at **upstream response headers**, not stream completion. Status 200 or `OK` proves acceptable headers, not a completed body. Missing experiment output and usage are censored observations—not zero tokens, zero elapsed work, or proof of an authentication failure.

Approximately 120-second waves support the caller-deadline hypothesis. Immediate 401/403/429, refresh failures, account cooldown, upstream 5xx, or failed tailnet health instead need separate investigation. The incident rejected proxy/network/authentication failure and local resource saturation for that window, not for all later failures. Longer output was demonstrated for one characterized dataset example, not all unobserved failed streams.

Potential mitigations remain reviewed choices: verify an SDK/client-side experiment path, shorten the deliverable and measure repeated runs, or verify a supported configurable timeout in the exact release. Do not use a low `max_tokens` ceiling as a substitute for concision: it can truncate required final sections. See [the runbook](../../docs/troubleshooting.md#phoenix-experiments-time-out-while-manual-playground-runs-succeed) and [full incident evidence](../../docs/incidents/2026-08-27-phoenix-experiment-timeouts.md).

## Focused change validation

Run `mise run ci` for repository checks. The [render validator](../../scripts/validate-gitops.sh#L57-L150) selects local `Application` manifests with `.spec.source.chart`. It rejects floating chart revisions and unsupported `valueFiles` or `parameters`, pulls the pinned chart archive, and renders it with committed `valuesObject` and inline `values`. It skips Helm tests and checks rendered resources with strict kubeconform, ignoring missing schemas. The Git-sourced proxy has no chart field, so this Helm render gate does **not** render or validate its external Kustomize source. A green render also says nothing about live Secret availability, admission, network enforcement, or completed provider streams. [Major Review](../../.github/workflows/major-review.yml#L83-L94) uses the same validator against the PR head and merge base and diffs the saved renders; this is chart evidence, not proxy promotion evidence.

Complement that static gate with targeted runtime checks:

- **Homarr:** verify the database mount, stable encryption Secret, and Proxmox API reachability.
- **Netdata:** verify both claiming paths, CoreDNS scraping, the rendered child `netdata.conf`, and cessation of DEM restart logs.
- **Phoenix:** verify two-key Secret injection, effective Recreate strategy and pod security context, provider decryption, and a completed streamed request. Before a schema migration, prove snapshot readiness.
- **Persistent state:** verify Longhorn volume group labels and advancing `status.lastBackupAt`; do not substitute the historical restore-point table for current evidence.
- **Proxy promotion:** run the specification's positive and negative trust-zone tests before declaring the boundary remediated.

These are runtime acceptance checks, not outcomes guaranteed by a successful render.
