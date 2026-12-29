# GitOps Troubleshooting

This guide covers application and platform reconciliation issues owned by
mothership-gitops. Omni, the Proxmox provider, machine classes, cluster
templates, SideroLink, split-horizon DNS, and Talos node substrate issues live
in `../Omni-Scale`.

## ArgoCD Redis HA Replica Pending or Drain Blocked

Symptom: an `argocd-ha-helm-redis-ha-server-*` or HAProxy pod stays Pending
with `didn't match pod anti-affinity rules`, or a worker drain hangs on a
Longhorn volume whose last replica is on the draining node.

Cause: redis-ha ran three replicas with required pod anti-affinity on Longhorn
RWO volumes, and only three workers are schedulable (control planes are
tainted). Draining any worker left its Redis pod with nowhere to go, and
Longhorn's `block-if-contains-last-replica` drain policy then blocked the
drain. Seen during the 2026-12-07 Talos roll, cleared live with a temporary
`offline-replica-rebuilding=true`.

Fix: `apps/argocd/ha-upgrade.yaml` sets `redis-ha.enabled: false`, so the
chart runs a single in-memory Redis Deployment with no PVC and no
anti-affinity. Redis is a disposable cache for ArgoCD. The fix reached the
cluster with the 2026-12-11 `argocd-ha-helm` promotion (#94), which pruned the
redis-ha StatefulSet. The failure mode returns if redis-ha runs again with
required anti-affinity on Longhorn RWO volumes across only three schedulable
workers, whether through a rollback to chart `7.9.1` or by re-enabling
`redis-ha` on any chart version.

## ArgoCD Broken After an argocd-ha-helm Sync

Symptom: after an `argo-cd` change merges, the application controller or
repo-server crash-loops, or every Application goes `Unknown`.

Cause: `argocd-ha-helm` auto-syncs ArgoCD's own install, so the merge deployed
the change. A controller that cannot run cannot sync itself back, and upstream
does not allow `argocd app rollback` on an auto-synced Application.

Before merging a risky `argo-cd` change, export ArgoCD's state. The file holds
secrets, so write it outside the checkout with owner-only permissions:

```bash
(umask 077 && argocd admin export -n argocd > "$HOME/argocd-export-$(date +%Y%m%d%H%M).yaml")
```

Fix forward first: most breakage is config that a new commit fixes while
ArgoCD still runs. Otherwise, from a workstation with a cluster-admin
kubeconfig:

1. **ArgoCD can still sync:** revert the merge commit on `main`. Auto-sync
   applies the revert; there is no diff step in between.
2. **ArgoCD cannot sync:** make Git and the live `argocd-ha-helm`
   Application want the last good revision *before* ArgoCD runs again.
   Otherwise self-heal redeploys the bad revision as soon as the restored
   controller reconciles.
   1. Revert every bad change to `apps/argocd/ha-upgrade.yaml` on `main`,
      including any failed fix-forward, so the auto-syncing parent
      `argocd-ha` delivers the last good spec too. The block below refuses
      to run until `main` matches the last good spec.
   2. Stop the application controller, clear any operation left in progress
      on both Applications, then set the live child Application to the last
      good spec. A running sync keeps the state it already loaded, so the
      controller must be down first. A sync of the parent resumes against the
      Git revision it already resolved, so it would reapply the bad child
      spec. The block stops on the first failed command:

      ```bash
      GOOD=<last good commit>
      (
        set -euo pipefail
        git fetch origin main
        git show "$GOOD":apps/argocd/ha-upgrade.yaml > /tmp/argocd-app.yaml
        git show origin/main:apps/argocd/ha-upgrade.yaml | diff -u /tmp/argocd-app.yaml -
        # StatefulSet by default; a Deployment if dynamicClusterDistribution is on
        kubectl -n argocd scale statefulset,deployment \
          -l app.kubernetes.io/name=argocd-application-controller --replicas=0
        kubectl -n argocd wait --for=delete pod \
          -l app.kubernetes.io/name=argocd-application-controller --timeout=180s
        for app in argocd-ha argocd-ha-helm; do
          op=$(kubectl -n argocd get application "$app" -o jsonpath='{.operation}')
          if [ -n "$op" ]; then
            kubectl -n argocd patch application "$app" --type json \
              -p '[{"op":"remove","path":"/operation"}]'
          fi
        done
        kubectl apply --server-side --force-conflicts -f /tmp/argocd-app.yaml
      )
      ```

   3. Apply the last good render directly. It restores the controller's
      replica count, so ArgoCD starts again only now:

      ```bash
      yq '.spec.source.helm.valuesObject' /tmp/argocd-app.yaml > /tmp/argocd-values.yaml
      helm template argocd-ha-helm argo-cd --repo https://argoproj.github.io/argo-helm \
        --version "$(yq '.spec.source.targetRevision' /tmp/argocd-app.yaml)" \
        -n argocd -f /tmp/argocd-values.yaml \
        | kubectl apply --server-side --force-conflicts -n argocd -f -
      ```

   4. Check that `argocd --core app get argocd-ha-helm` reports the last good
      chart version, Synced and Healthy, and that every pod in
      `kubectl -n argocd get pods` is Running and Ready, apart from Job pods
      that show Completed. Synced alone does not prove the components work.

   Delete objects that only the bad revision rendered (diff the two
   `helm template` outputs). Across a major version, also check the tracking
   method: v3 tracks by annotation, v2 by label.
3. **Last resort:** `argocd admin import -n argocd - < "$HOME/argocd-export-….yaml"`.

Never run `helm uninstall argocd-ha-helm`: it deletes the live ArgoCD. The
worked rollback plan for the v2→v3 promotion is on
[#94](https://github.com/basher83/mothership-gitops/issues/94).

## Application Stuck Progressing

Symptom: an ArgoCD Application stays in `Progressing`.

Common causes are an Ingress resource without an active controller/address, or
a Deployment waiting on pods that cannot schedule because of resource requests,
node selectors, taints, or anti-affinity.

If a chart creates an Ingress that this repo does not use, disable the chart's
built-in ingress and use a local Tailscale Ingress manifest instead:

```yaml
helm:
  valuesObject:
    ingress:
      enabled: false
```

If pods cannot schedule because the cluster lacks schedulable workers, fix the
machine classes or cluster template in `../Omni-Scale`.

## Longhorn Helm Sync Attempts a Downgrade

Symptom: `longhorn-helm` is healthy at runtime but `OutOfSync`, and its ArgoCD
operation fails after repeated attempts to run `longhorn-pre-upgrade`. The live
Longhorn workloads may remain healthy on a newer chart revision.

Before retrying the sync, compare the desired chart revision with the revisions
in the Application history:

```bash
kubectl -n argocd get application longhorn-helm \
  -o jsonpath='{.spec.source.targetRevision}{"\n"}{range .status.history[*]}{.deployedAt}{"\t"}{.revision}{"\n"}{end}'
```

An exact pin can become a downgrade request when it reaches the cluster after a
wildcard revision has already allowed a newer chart to deploy. On 2026-08-16,
Longhorn `1.12.1` had been running since 2026-08-14, but the later-reconciled Git
state pinned `1.12.0`. ArgoCD then attempted `1.12.0`; the pre-upgrade Job
reached its backoff limit after five retries. The Job's exact error output was
no longer retained, so the history proves the downgrade trigger but not the
hook's internal rejection reason.

Recover in Git:

1. Move `spec.source.targetRevision` forward to the deliberately selected
   revision. Do not force the live release back to the stale pin.
2. Set `preUpgradeChecker.jobEnabled: false` in the Longhorn Helm values.
   Longhorn's chart explicitly directs ArgoCD and other GitOps installations to
   disable this hook.
3. Preserve `prune: false` on both the parent and nested Longhorn Applications.
4. Commit and push the convergent desired state, then let ArgoCD retry it.

If the live release already matches the corrected revision, ArgoCD may become
`Synced` and `Healthy` without starting a new operation. Its historical
`operationState` can then remain `Failed`, which keeps Radar's
`gitops_operation_failed` issue active. Verify that the desired revision, live
chart version, and rendered resources agree before clearing that history. Then
run one no-prune sync of the convergent revision:

```bash
argocd app sync longhorn-helm \
  --app-namespace argocd \
  --revision <matching-revision>
```

CLI access and login are covered in [`argocd-cli.md`](argocd-cli.md).
If an ArgoCD API session is unavailable, the Kubernetes-side equivalent is a
one-time operation request. Keep `prune: false`, use the already-verified
revision, and do not use this to force a downgrade:

```bash
kubectl -n argocd patch application longhorn-helm --type=merge \
  -p '{"operation":{"sync":{"revision":"<matching-revision>","prune":false,"syncOptions":["CreateNamespace=true","ServerSideApply=true","SkipDryRunOnMissingResource=true"]}}}'
```

ArgoCD removes the requested operation after processing it. Confirm the new
`operationState.phase` is `Succeeded` and Radar no longer reports the failed
operation.

The chart instruction is recorded in the
[Longhorn `1.12.0` values](https://github.com/longhorn/longhorn/blob/v1.12.0/chart/values.yaml).

## Netdata Child DEM Plugin Restarts Every 10 Seconds

Symptom: every `netdata-child` pod logs `discovery pipeline: zero enabled
providers` from `plugin=dem` about every 10 seconds. Collection still works.

The Netdata Agent v2.13 image (`image.tag: stable`) ships the DEM (Digital
Experience Monitoring) plugin enabled by default. On the Kubernetes child it
finds no discovery providers, exits, and the Agent respawns it (#134). The
parent and `k8s-state` pods are not affected. The repo does not use DEM, so
`apps/netdata/application.yaml` disables it on children with `[plugins] dem =
no` in `child.configs.netdata.data`.

That `data` value is a full string override: it replaces the chart's default
child `netdata.conf`. Re-check the chart's `child.configs.netdata.data`
default on each chart bump and keep the copied keys in sync.

## Radar Shows No CPU or Memory Samples While Netdata Is Healthy

Symptom: Radar's Capacity view renders scheduling capacity, but actual usage is
unavailable and MCP `top_resources` reports `metricsAvailable: false`. Netdata
can still show healthy CPU, memory, disk, and Kubernetes cgroup telemetry.

These are separate data paths. Radar's cluster scheduling ledger uses node
allocatable capacity and pod requests, so it works without a metrics backend.
Actual CPU and memory samples require the Kubernetes Metrics API, while Radar's
PromQL views require a configured Prometheus-compatible endpoint. Netdata
collecting the same class of telemetry does not automatically connect it to
Radar. Treat unavailable usage as unknown, not zero; Radar documents this
separation in its [Capacity guide](https://radarhq.io/docs/features/capacity).

Radar sets `rbac.metrics: true` (since 2026-12-11), so its ServiceAccount can
already read `metrics.k8s.io`. A 2026-12-11 check still found no
`metrics.k8s.io` APIService and no Prometheus or VictoriaMetrics workload, so
live CPU and memory widgets stay empty until metrics-server is installed and
validated. On Talos that also needs kubelet serving certificates metrics-server
can verify, which is a substrate change in `../Omni-Scale`.

Configure Radar's Prometheus integration separately when PromQL or historical
metrics are wanted. Validate the Metrics API before diagnosing Radar itself:

```bash
kubectl get apiservice v1beta1.metrics.k8s.io
kubectl get --raw /apis/metrics.k8s.io/v1beta1/nodes
```

## Radar Reports Longhorn PDBs Blocking Evictions

Symptom: Radar reports one warning for each Longhorn instance-manager
PodDisruptionBudget because it selects one healthy pod and permits zero
voluntary disruptions.

This is expected storage protection, not an active workload failure. Longhorn
uses strict instance-manager PDBs to prevent a drain from evicting the last
healthy process serving attached volumes. Do not apply Radar's generic advice
to relax these PDBs during normal operation.

For planned node maintenance, verify volume and replica health and follow
Longhorn's controlled drain procedure. A blocked drain is a maintenance gate
to investigate, not evidence that the PDB should be weakened. See Longhorn's
[maintenance guidance](https://longhorn.io/docs/1.12.0/maintenance/maintenance/)
and [PDB behavior with cluster autoscaling](https://longhorn.io/docs/1.12.0/high-availability/k8s-cluster-autoscaler/).

## Phoenix Experiments Time Out While Manual Playground Runs Succeed

Symptom: Phoenix server-side experiments produce terminal `timeout after 3
retries` rows or no output for some examples, while the same provider and proxy
complete manual Playground requests. Proxy logs may show successful status 200
responses with short latency even when Phoenix later records a timeout.

Do not infer an authentication or network refusal from the missing experiment
output alone. Phoenix 20.4.0 applies a 120-second wall-clock deadline around the
complete streamed response. Its timeout path retries the task but does not
persist partial output or token usage in the experiment result. Proxy-emitted
request spans stored in Phoenix can still retain request-to-upstream-header
timing. The deployed Anthropic OAuth proxy's `request completed` log and span
are both header-time, not stream-completion time.

First, identify the Phoenix timeout cadence:

```bash
kubectl -n phoenix logs deploy/phoenix-helm --since=24h \
  | rg 'TaskWorkItem .* timed out|circuit breaker'
```

Approximately 120-second waves support the caller-deadline path. Immediate
401, 403, or 429 responses, failed token refreshes, account cooldown, upstream
5xx responses, or a failing tailnet health check instead support transport,
authentication, or provider hypotheses and must be investigated separately.

In Phoenix, also inspect the `anthropic-oauth-proxy` project for
`proxy_request` spans in the timeout windows. A matching batch with `OK` status
shows that requests reached the proxy and received acceptable upstream response
headers; it does not prove the streamed body completed. Correlate this surface
with experiment results and Playground spans rather than treating any one of
them as the complete evidence population.

For completed comparison runs, inspect both wall-clock latency and completion
tokens. Do not treat a timed-out experiment result with no partial output or
usage as zero duration or zero generated tokens. A manual span longer than 120
seconds can complete successfully because the Playground request is not under
the server-side experiment deadline.

Mitigation remains a reviewed choice: verify a client-side experiment path,
shorten the requested deliverable and measure it, or adopt a supported
configurable timeout if Phoenix exposes one. Do not set a low `max_tokens`
value merely to fit the deadline; it can truncate the final sections rather
than make the response concise.

The full evidence, rejected hypotheses, and open corrective actions are in the
[2026-08-27 incident report](incidents/2026-08-27-phoenix-experiment-timeouts.md).

## Phoenix OOM-Killed by a Large Span Query

Symptom: the gateway returns 502 for Phoenix, and the pod shows a new restart
with `lastState.terminated.reason: OOMKilled`.

A GraphQL `spans` query that selects `attributes` makes Phoenix load and parse
the full JSON of every span on the page before it replies. LLM spans carry whole
prompts. On 2026-12-28 the 850 LLM spans in `assistant_agent` held 637 MB, and
one query for all of them needed at least 3 GiB on top of idle.

Select only the fields you need. `modelName`, `startTime`, `statusCode` and the
token counts are fields on `Span`, so none of them needs `attributes`:

```graphql
{ node(id: "<project id>") { ... on Project {
  spans(first: 1000, filterCondition: "span_kind == 'LLM'") {
    edges { node { startTime statusCode modelName } }
  }
} } }
```

When you do need `attributes`, filter to the few spans you want. Small pages
alone are not enough, because memory is not fully released between requests:
walking those spans 50 at a time still grew a local Phoenix to 1.9 GiB.

The 6Gi limit in `apps/phoenix/application.yaml` is headroom, not a guarantee.
The cost of an `attributes` query grows with the project.

## Radar Repeats Argo Application “Spec Changed”

Symptom: Radar records an ArgoCD Application generation change every few
minutes and classifies it as an unspecified spec or configuration change, even
when no Git commit or field-level spec change occurred.

Check whether the installed Application CRD exposes a status subresource:

```bash
kubectl get crd applications.argoproj.io \
  -o jsonpath='{range .spec.versions[*]}{.name}{"\t"}{.subresources}{"\n"}{end}'
```

On 2026-08-16, every live Application showed this cadence and the storage
version of the CRD had `subresources: {}`. Without a `/status` subresource,
normal controller status writes update the main custom resource and can advance
`metadata.generation`. Radar sees the generation change but has no field-level
record, so its generic label is not proof that `.spec` changed. Kubernetes
documents the generation and status-subresource behavior in its
[CRD reference](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/).

Treat this explanation as high-confidence unless an audit log or consecutive
raw-object diff proves the changing field. Before responding to a Radar record,
inspect the ArgoCD desired-versus-live diff and the Application's actual `spec`.
A generation-only record should not trigger a sync or rollback.

## ExternalSecret Causes Parent App OutOfSync

Symptom: the parent Application shows `OutOfSync` while child Helm apps are
Synced. The `ExternalSecret` resource appears drifted.

External Secrets Operator adds default fields that are not normally committed
to git:

- `conversionStrategy: Default`
- `decodingStrategy: None`
- `metadataPolicy: None`

Add `ignoreDifferences` to the parent Application:

```yaml
spec:
  ignoreDifferences:
    - group: external-secrets.io
      kind: ExternalSecret
      jqPathExpressions:
        - .spec.data[].remoteRef.conversionStrategy
        - .spec.data[].remoteRef.decodingStrategy
        - .spec.data[].remoteRef.metadataPolicy
```

The wildcard covers every `spec.data` entry, including keys added later. Do not
use index-specific JSON pointers: they silently stop covering entries beyond
the enumerated indexes. Also set `RespectIgnoreDifferences=true` on the
Application.

## Helm App Drifts From ESO-Managed Secret

Symptom: a Helm Application repeatedly flips between `OutOfSync` and `Synced`
because a Secret created by an `ExternalSecret` changes.

When a chart references an `existingSecret` created by ESO, ESO refreshes the
Secret and ArgoCD may detect drift. Add an ignore rule for that Secret:

```yaml
spec:
  ignoreDifferences:
    - group: ""
      kind: Secret
      name: <secret-name>
      jsonPointers:
        - /data
        - /metadata/annotations
        - /metadata/labels
  syncPolicy:
    syncOptions:
      - RespectIgnoreDifferences=true
```

## Tailscale Proxy Pods Hit PodSecurity

Symptom: Tailscale proxy pods fail to create with a PodSecurity violation.

```text
pods "ts-xxx-0" is forbidden: violates PodSecurity "baseline:latest": privileged
```

Tailscale proxy pods need privileged networking. Label the namespace to allow
privileged pods. This repo carries that pattern in
`apps/tailscale-operator/namespace.yaml`.

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: tailscale-operator
  labels:
    pod-security.kubernetes.io/enforce: privileged
    pod-security.kubernetes.io/audit: privileged
    pod-security.kubernetes.io/warn: privileged
```

## Helm Chart Does Not Propagate Service Annotations

Symptom: Tailscale exposure annotations in Helm values do not appear on the
deployed Service.

Some Helm charts do not template service annotations or use a non-standard
value path. Prefer a local Tailscale Ingress manifest where possible. If service
annotations are required, add an ArgoCD ignore rule to preserve operator-managed
or manually applied annotations:

```yaml
spec:
  ignoreDifferences:
    - group: ""
      kind: Service
      name: <service-name>
      jsonPointers:
        - /metadata/annotations/tailscale.com~1expose
        - /metadata/annotations/tailscale.com~1hostname
        - /metadata/finalizers
```

The `~1` sequence is JSON Pointer encoding for `/` in annotation keys.

## Tailscale Service Exposure Uses Backend Port

Symptom: a Service exposed via `tailscale.com/expose` requires a port in the URL,
such as `http://myapp.tailnet.ts.net:8080`.

Service annotation exposure forwards the backend port. It does not remap to
HTTPS on 443. For browser UIs, use Tailscale Ingress instead:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: myapp
  namespace: myapp
spec:
  ingressClassName: tailscale
  defaultBackend:
    service:
      name: myapp-service
      port:
        number: 8080
  tls:
    - hosts:
        - myapp
```

Tailscale Ingress serves on port 443 with automatic TLS and avoids port suffixes
in browser URLs. First access can be slow while the certificate is provisioned.

## Radar Returns 403 Through Tailscale Ingress

Symptom: after a Radar chart upgrade, `https://radar.tailfb3ea.ts.net` (UI and
`/mcp`) returns `403`, while in-cluster requests to `radar.radar` still work.

Radar chart 1.18.3 and later (radar PR #2354, DNS-rebinding protection) answers
`403` to unknown `Host` headers when `auth.mode: none`. Tailscale Ingress
proxies preserve the original `Host`, and the repo's Ingress lives in
`apps/radar/ingress.yaml` rather than the chart's `ingress.hosts`, so the
chart does not allow the tailnet FQDN automatically. List it in
`allowedHosts` in `apps/radar/application.yaml`:

```yaml
allowedHosts:
  - radar.tailfb3ea.ts.net
```

Use `trustedOrigins` only if a proxy rewrites the `Host` header.

## Deployment Strategy Change Stuck (ServerSideApply)

Symptom: changing a Deployment's `strategy.type` between `RollingUpdate` and
`Recreate` leaves the Application stuck; ArgoCD retries and gives up, and the
deployment keeps the old strategy.

ServerSideApply patches the `type` field but does not remove the stale
`rollingUpdate` sub-fields, and Kubernetes rejects the apply because
`rollingUpdate` is forbidden when type is `Recreate`.

Fix with a JSON patch to remove the stale fields:

```bash
kubectl patch deployment <name> -n <ns> --type='json' \
  -p='[{"op":"remove","path":"/spec/strategy/rollingUpdate"},{"op":"replace","path":"/spec/strategy/type","value":"Recreate"}]'
```

Alternatively, force a full resource replacement:

```bash
argocd app sync <app> --replace
```

Prevention: when a chart needs `Recreate`, also set `rollingUpdate: null` in
values so SSA clears the sub-fields (see `apps/phoenix/application.yaml`).

## Longhorn Engines Stay on Old Images After an Upgrade

Symptom: after a Longhorn chart upgrade, `volumes.longhorn.io`
`status.currentImage` still shows older `longhorn-engine` tags, and several
`engineimages.longhorn.io` stay deployed with a non-zero `refCount`.

Longhorn upgrades volume engines automatically only when the setting
`concurrent-automatic-engine-upgrade-per-node-limit` is above `0`. Until
2026-12-07 it was unset here, so engines accumulated across v1.10.1 to v1.12.1
through several chart upgrades. It is now `1` in
`apps/longhorn/application.yaml` (`defaultSettings`) and on the live Setting.
Set the live Setting directly too; do not assume a change to the chart's
`defaultSettings` reaches an existing install:

```bash
kubectl -n longhorn-system patch settings.longhorn.io \
  concurrent-automatic-engine-upgrade-per-node-limit --type merge -p '{"value":"1"}'
```

To upgrade a volume by hand, live, while it stays attached (V1 engine), patch
its engine image and wait until the volume is `healthy` and every replica runs
the new image before moving to the next volume:

```bash
kubectl -n longhorn-system patch volumes.longhorn.io <pvc-...> --type merge \
  -p '{"spec":{"image":"docker.io/longhornio/longhorn-engine:<version>"}}'
kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume=<pvc-...> \
  -o custom-columns=N:.metadata.name,IMG:.status.currentImage,STATE:.status.currentState
```

On 2026-12-07 each live upgrade took about 5 seconds with no pod restarts.
Delete an old `engineimages.longhorn.io` only once its `refCount` is `0`.

## Helm Chart Value Gotchas

Symptom: a Helm value appears correct but has no effect on the deployed
resources.

Some charts use non-obvious value keys. Always verify against the chart's
actual `values.yaml`. Known cases in this repo:

**Homarr** (`homarr-labs/homarr`) — persistence key is `homarrDatabase`,
not `database`:

```yaml
persistence:
  homarrDatabase:        # NOT persistence.database
    enabled: true
    storageClassName: longhorn
```

**Tailscale Operator** (`tailscale/tailscale-operator`) — there is no
`oauth.*.existingSecret` key. `oauth.clientId` and `oauth.clientSecret` are
plain strings; setting them to a map renders a chart-owned `operator-oauth`
Secret with stringified-map values that races the ESO-managed Secret on every
sync (#95). Omit the `oauth` block entirely: the chart (verified on 1.104.7)
then renders no Secret and mounts the precreated `operator-oauth` Secret from
`apps/tailscale-operator/externalsecret.yaml`. `oauthSecretVolume` replaces
that default volume when the credentials come from elsewhere, for example a
Secret with a different name or a CSI secrets-store volume (the chart's
`values.yaml` has a commented `csi` example).

```yaml
# NOT oauth.clientId.existingSecret / oauth.clientSecret.existingSecret
apiServerProxyConfig:
  mode: "true"
```

## Chart Download Times Out in Fast Gate

Symptom: `mise run validate:gitops` (Fast Gate) fails with
`Error: Get "https://github.com/.../<chart>.tgz": context deadline exceeded`.
The chart named differs between runs, and other runs in the same minutes pass.

Cause: the download host is timing out, not the manifest.
`scripts/validate-gitops.sh` tries each chart download up to 3 times and logs
`chart download failed (attempt N of 3)`. It stops downloading 300 s into the
run and logs `300 s download budget used up`, so it fails with its own error
before the 10-minute job limit. An error ending in "not found" is not retried.

Fix: if the attempts or the budget ran out, re-run the job once the host
recovers. If the same chart fails on every run, the repository itself has moved
or gone; see the next section.

## Schema Download Refused in Fast Gate

Symptom: `mise run validate:gitops` (Fast Gate) fails with
`failed downloading schema at https://raw.githubusercontent.com/... giving up
after 3 attempt(s)`. The schema named can differ between runs, and other runs in
the same minutes pass (#218).

Cause: GitHub refused the download, through a rate limit or a brief outage. The
log doesn't say which. The manifest is not at fault. `scripts/validate-gitops.sh`
runs kubeconform up to 4 times, waiting 15, 30 and 60 s, and logs
`schema download failed (attempt N of 4)`. It does not start a wait that would
pass the 300 s download budget it shares with chart downloads. Any other
kubeconform failure, such as an invalid manifest, is not retried.

Fix: re-run the job after a few minutes.

## Could Not Find Schema in Fast Gate

Symptom: `mise run validate:gitops` (Fast Gate) fails with
`<file> - <Kind> <name> failed validation: could not find schema for <Kind>`.
A path under `rendered/` is a chart's output; any other path is a manifest in
`apps/`.

Cause: no schema matches the resource's `apiVersion` and `kind`. The gate builds
schemas for custom resources from the CRDs that the charts in `apps/` render,
and only for the versions those CRDs serve (#223). So one of these is true:

- The `apiVersion` or `kind` is misspelled.
- A chart upgrade stopped serving that version. Move the manifest to a version
  the new chart serves, in the same PR.
- No chart in `apps/` installs the CRD, for example because it comes from
  another repository. The gate can't check such a resource. Teach
  `build_crd_schemas` in `scripts/validate-gitops.sh` where to read that CRD;
  don't bring back `-ignore-missing-schemas`, which would hide the other causes.
- Built-in kinds such as Service fail too: the schema host has no schemas for
  the `kubernetes_version` set in `scripts/validate-gitops.sh`.
- The schema exists but does not compile. kubeconform gives the same message for
  that. If the `apiVersion` and `kind` are right and the chart serves them,
  look for a construct in the CRD that `build_crd_schemas` converts wrongly.

## Chart Repository Index Returns 404

Symptom: `mise run validate:gitops` (Fast Gate) fails with
`looks like "<repo>" is not a valid chart repository or cannot be reached ...
index.yaml : 404 Not Found`, and the Renovate Dependency Dashboard reports
`Failed to look up helm package <chart>: no-result`. Every branch fails the
same way, including `main`, because the gate renders every pinned chart.

Cause: the upstream HTTP Helm repository stopped serving `index.yaml`. Homarr's
`homarr-labs.github.io/charts/` index began returning 404 on 2026-12-05.

Fix: if upstream also publishes to an OCI registry, point the Application at
it. Write `repoURL` without a scheme (`ghcr.io/homarr-labs/charts`, the same
form as `apps/phoenix/application.yaml`); Argo CD treats a scheme-less
`repoURL` as OCI, and `scripts/validate-gitops.sh` prefixes `oci://`. Before
switching, confirm the OCI artifact matches the old one (compare the release
`.tgz` digest). Renovate then names the dependency `<registry>/<chart>`
(for example `ghcr.io/homarr-labs/charts/homarr`), so update any
`matchPackageNames` in `renovate.json` that used the bare chart name.

## Workflow Lint Blocks Every PR

Symptom: `lint:workflows` (Fast Gate) fails on PRs that did not touch
`.github/workflows/`, or `mise` cannot install `arbitre`. A failed install also
stops Major Review, which installs the same `mise.toml` tools.

Cause: a false positive or crash in `arbitre`, or its download is unavailable.
Version 3 is a rewrite first released on 2026-12-17. Read the finding first: if
it is correct, fix the workflow.

Fix, smallest step first:

1. One wrong finding: put `# arbitre ignore=<rule-id>` on the line above it,
   with the reason in a comment. The rule ID is in brackets after the finding.
   For any finding inside a `run:` script, put the comment above the `run:` key
   instead. Inside the script it is script text and ignores nothing. Above `run:`
   it covers the whole script, so for `shellcheck` name the code
   (`# arbitre ignore=SC2086`), not the rule.
2. One wrong rule: set `<rule-id>: off` under `rules` in
   `.github/arbitre.yaml`.
3. An `arbitre` update broke it: set `arbitre` in `mise.toml` back to the last
   version that passed.
4. `arbitre` itself is broken: go back to `actionlint` by reverting the merge
   commit of [#203](https://github.com/basher83/mothership-gitops/pull/203) in
   a PR. That PR's own Fast Gate runs `actionlint`, so `arbitre` cannot block
   it. The revert also restores the older mise `min_version`.

   ```bash
   git revert -m 1 <merge commit of #203>
   ```

   Later changes near the same lines, including steps 2 and 3, can make the revert
   conflict. Resolve each file, then run `git revert --continue`:

   - `mise.toml`: replace the `arbitre` line with `actionlint = "1.7.12"`, set
     `lint:workflows` to run `actionlint`, and keep every other tool's current
     version.
   - `.github/arbitre.yaml`: delete it with `git rm`.
   - `docs/`: remove the `arbitre` text and keep everything added since.

   `actionlint` 1.7.12 rejects runner labels newer than its list, such as
   `ubuntu-26.04`. If a workflow uses one, add it in the same PR to
   `.github/actionlint.yaml`:

   ```yaml
   self-hosted-runner:
     labels:
       - ubuntu-26.04
   ```

A repository admin can bypass the required check. Use that only when the
revert PR is blocked by something else.
