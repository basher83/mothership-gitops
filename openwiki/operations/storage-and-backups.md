---
type: operations-guide
title: Longhorn durability, backup enrollment, and upgrades
description: How PVCs use Longhorn storage and scheduled MinIO backups over Tailscale, with safeguards for deletion, upgrades, snapshots, and cluster rebuilds. Explains backup tier wiring and the limits of declarative configuration as recovery evidence.
tags: [storage, longhorn, backups, recovery, gitops]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:00:01.918Z
sources:
  - id: openwiki-source-2840a0ee7f2cb10fc28a2016
    resource: repo://.github/major-review.md
  - id: openwiki-source-67ed8df8bbceccf748639b1f
    resource: repo://apps/argocd/ha-upgrade.yaml
  - id: openwiki-source-e99714b8d7455d6ca787a7a0
    resource: repo://apps/external-secrets/clustersecretstore.yaml
  - id: openwiki-source-fe1284d994b28082f8ac7238
    resource: repo://apps/longhorn/application.yaml
  - id: openwiki-source-5ff7c0f70398fd0a2646c58b
    resource: repo://apps/longhorn/externalsecret.yaml
  - id: openwiki-source-2f12702c993fb7b1d645cce3
    resource: repo://apps/longhorn/minio-egress.yaml
  - id: openwiki-source-9f5d6d8c1290857654ba2949
    resource: repo://apps/longhorn/recurringjobs.yaml
  - id: openwiki-source-0e8d661c9fdd6bf2f78501e0
    resource: repo://apps/longhorn/storageclasses.yaml
  - id: openwiki-source-d79ebd0d118d70abd0f9ffe5
    resource: repo://apps/phoenix/application.yaml
  - id: openwiki-source-2c27f199195c739deb177b51
    resource: repo://apps/radar/application.yaml
  - id: openwiki-source-8223aa7ee93a67a7e22499e2
    resource: repo://apps/root.yaml
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-a6b37dd33dd7684e105183b7
    resource: repo://docs/backup-storage.md
  - id: openwiki-source-24da63931d7b260f1749f6ef
    resource: repo://docs/troubleshooting.md
  - id: openwiki-source-39a4127e452b82dabf791321
    resource: repo://major-review/src/reviewer/gate.ts
  - id: openwiki-source-08df4b1348c29c3d67a05276
    resource: repo://major-review/test/offline.test.ts
  - id: openwiki-source-553ea1e631591d0b22f508ab
    resource: repo://minio-config/longhorn-backups-policy.json
  - id: openwiki-source-8175f678b4142601a495a04e
    resource: repo://scripts/validate-gitops.sh
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:00:01.918Z" }
---

# Longhorn durability, backup enrollment, and upgrades

Longhorn is the persistence substrate; MinIO on TrueNAS is the separate S3 backup destination. Replicas, local snapshots, and off-volume backups solve different problems. A healthy ArgoCD Application or a declared backup schedule is not evidence that a usable recovery point exists.

## Ownership and persistence path

The parent `longhorn` Application in [apps/root.yaml](../../apps/root.yaml#L114-L153) reconciles `apps/longhorn` at wave 5. It owns local configuration and the nested `longhorn-helm` Application. The nested Application installs chart **1.13.1** in `longhorn-system`, with self-healing enabled and the pre-upgrade checker Job disabled.

[Helm settings](../../apps/longhorn/application.yaml) configure two replicas, `/var/lib/longhorn` as the data path, a 10% minimum available storage setting, and default disk creation on labeled nodes. The chart creates the default `longhorn` StorageClass with two replicas. These are desired settings, not proof that two healthy replicas are currently available.

```mermaid
flowchart TD
  PVC["Workload PVC"] --> SC["StorageClass: longhorn or tiered class"]
  SC --> CSI["driver.longhorn.io provisions Longhorn volume"]
  CSI --> Volume["Longhorn volume and replica scheduling"]
  Volume --> Disk["Replica data at /var/lib/longhorn"]
  SC -. "tiered classes only: isGroup true" .-> Selection["Volume labels: short tier or backup-tier group"]
  Labels["Manual labels on existing Longhorn volume"] --> Selection
  Selection --> Critical["critical + backup-critical: every 4 hours, retain 42"]
  Selection --> Important["important + backup-important: daily at 02:00, retain 14"]
  Selection --> Standard["standard + backup-standard: Sunday at 03:00, retain 4"]
  Critical --> Jobs["One backup job per tier and run"]
  Important --> Jobs
  Standard --> Jobs
  Volume --> Jobs
  Infisical["Infisical prod /longhorn"] --> ESO["ExternalSecret via infisical-longhorn"]
  ESO --> Secret["longhorn-backup-credentials: S3 keys and AWS_ENDPOINTS"]
  Secret -. "credentials and endpoint" .-> Jobs
  Jobs --> Egress["minio-truenas Tailscale egress Service"]
  Egress --> Tailnet["truenas-scale.tailfb3ea.ts.net:9000"]
  Tailnet --> Minio["TrueNAS MinIO: longhorn-backups bucket"]
```
*Data and credential paths for enrolled volumes: either group alias selects the same tier job over tailnet MinIO connectivity. Verify volume labels and advancing `status.lastBackupAt`; the default `longhorn` class does not enroll backups.*

The [tiered StorageClasses](../../apps/longhorn/storageclasses.yaml) all use `driver.longhorn.io`, two replicas, `ext4`, `staleReplicaTimeout: "2880"`, immediate binding, and volume expansion. Their `fromBackup` value is empty: ordinary provisioning is not a restore request.

For workload context, see [Workload services](../architecture/workload-services.md).

## Backup tiers: intent versus effective membership

[RecurringJobs](../../apps/longhorn/recurringjobs.yaml) define the following backup tasks, each with `concurrency: 1`:

| Group aliases for the same tier | Job name | Cron | Retain count | Nominal history at successful cadence |
|---|---|---|---|---|
| `critical`, `backup-critical` | `backup-critical` | `0 */4 * * *` | 42 | 7 days |
| `important`, `backup-important` | `backup-important` | `0 2 * * *` | 14 | 14 days |
| `standard`, `backup-standard` | `backup-standard` | `0 3 * * 0` | 4 | 4 weeks |

Retention is a **count**, not a guaranteed recovery window. Missed jobs, failed transfers, or an unselected volume invalidate the nominal history. The manifest does not declare a timezone; do not interpret these times as a documented operator-local timezone.

### New volumes

The repository intends `longhorn-critical`, `longhorn-important`, and `longhorn-standard` to attach the corresponding tier when provisioning a PVC:

```yaml
spec:
  storageClassName: longhorn-critical
```

The committed classes use group selectors such as:

```yaml
recurringJobSelector: '[{"name":"backup-critical","isGroup":true}]'
```

With `isGroup: true`, `backup-critical` names a **group**, even though it also happens to be the job name. Each RecurringJob now declares both the short `<tier>` group used by manual labels and the `backup-<tier>` group used by StorageClasses. Both select the same schedule; a volume matching both forms is backed up once per run and needs no duplicate job.

Keep both aliases: existing volumes carry both forms. StorageClass parameters are immutable, so resolve selector compatibility on the RecurringJob side, not by deleting and recreating classes. See the [enrollment explanation](../../docs/backup-storage.md#storageclasses-for-new-volumes).

The default **`longhorn` class has no automatic backup tier**. Merely using Longhorn is not enrollment in recurring backups.

### Existing volumes and rebuild assignments

For an already provisioned volume, apply the recurring-job group label to the **Longhorn Volume**, not the PVC. A StorageClass declaration is a provisioning input, not proof of existing-volume membership.

```bash
# Get volume name from PVC
kubectl get pvc <pvc-name> -n <namespace> -o jsonpath='{.spec.volumeName}'

# Label volume for tier
kubectl label volumes.longhorn.io <volume-name> -n longhorn-system \
  recurring-job-group.longhorn.io/<tier>=enabled
```

The [rebuild mapping](../../docs/backup-storage.md#volume-tier-assignments) calls for:

| Namespace | PVC | Tier to reapply |
|---|---|---|
| `homarr` | `homarr-database` | `critical` |
| `netdata` | `netdata-parent-database`, `netdata-parent-alarms`, `netdata-k8s-state-varlib` | `standard` |
| `phoenix` | `phoenix-helm-data-pvc` | `critical` |
| `anthropic-oauth-proxy` | `anthropic-oauth-credentials` | `important` |

This is an operational assignment list, not evidence of current labels. Re-resolve PVC volume names after a rebuild; do not assume old volume identities or labels survived. The former ArgoCD Redis HA PVCs are no longer in this mapping: [ArgoCD now disables Redis HA](../../apps/argocd/ha-upgrade.yaml) and uses a disposable in-memory Redis Deployment without a PVC. The [drain incident](../../docs/troubleshooting.md#argocd-redis-ha-replica-pending-or-drain-blocked) explains why; do not reintroduce the old three-volume assignment as a rebuild prerequisite.

Keep application coverage distinct:

- **Phoenix** still requests the default `longhorn` class, but the backup guide now assigns `phoenix/phoenix-helm-data-pvc` to **critical** via manual volume labeling. That documented assignment is not automatically reconciled onto an existing volume; inspect its actual labels and backup status. Manual migration snapshots and recorded one-off backups alone do not establish recurring coverage.
- **OAuth credentials** at `anthropic-oauth-proxy/anthropic-oauth-credentials` are documented as **important**, also requiring volume-level enrollment verification rather than assuming the mapping table changed live state.
- **Radar** requests `longhorn-standard`. Its `backup-standard` group is accepted by the standard RecurringJob alongside `standard`, giving intended weekly enrollment without changing the class.

Verify effective enrollment on the **Longhorn Volume**, not only PVC or StorageClass intent. Inspect `recurring-job-group.longhorn.io/*` labels, then confirm `status.lastBackupAt` advances after the next scheduled run:

```bash
kubectl -n longhorn-system get volumes.longhorn.io <volume-name> --show-labels
kubectl -n longhorn-system get volumes.longhorn.io <volume-name> \
  -o jsonpath='{.status.lastBackupAt}{"\n"}'
```

An enabled label proves selection intent, not successful transfer or restore readiness.

## MinIO credentials, connectivity, and permissions

The configured target is `s3://longhorn-backups@us-east-1/`, using Secret `longhorn-backup-credentials`. The [ExternalSecret](../../apps/longhorn/externalsecret.yaml) refreshes hourly through `ClusterSecretStore/infisical-longhorn`, which reads the `prod` `/longhorn` scope in Infisical. It creates an owner-managed Secret containing:

- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`
- `AWS_ENDPOINTS` — the endpoint value must include protocol and port.

The [egress Service](../../apps/longhorn/minio-egress.yaml) is `minio-truenas` in `longhorn-system`, an `ExternalName` Service annotated with `tailscale.com/tailnet-fqdn: truenas-scale.tailfb3ea.ts.net`. Its committed `externalName: placeholder` is not the final routing target. The parent ignores `/spec/externalName` differences so operator-managed routing is not overwritten. The backup guide identifies the MinIO API on port `9000`; the actual secret endpoint value is not committed here.

The [MinIO policy](../../minio-config/longhorn-backups-policy.json) allows bucket listing on `longhorn-backups` and object get, put, delete, and multipart operations within that bucket. It additionally permits global `s3:ListAllMyBuckets` for compatibility. This is not an immutable backup policy: object deletion is explicitly allowed. The policy file alone does not prove it is installed or that credentials are valid.

See [Secrets](../integrations/secrets.md) and [Tailscale networking](../integrations/tailscale-networking.md) for integration ownership.

## Deletion protection is not data retention

Preserve **`prune: false` on both `longhorn` and `longhorn-helm`**. The parent disables automated pruning of its local configuration resources and nested Application; the child separately disables automated pruning of chart-owned CRDs and controllers. Neither flag controls ordinary workload Applications' pruning or promises protection for their PVCs. If a chart stops rendering a CRD, pruning it would delete the custom resources stored under it and destroy storage control-plane state. See [Sync Policy Exceptions](../../docs/architecture.md#sync-policy-exceptions).

This safeguard is narrow. Application-level no-prune, per-resource protection, PV reclaim policy, replicas, snapshots, and off-cluster backups are separate controls, not substitutes:

- `prune: false` is an Application policy, not a per-resource deletion lock. In particular, the chart-owned CRDs are not individually protected from pruning; retain the nested no-prune policy rather than assuming resource annotations make it redundant.
- All three repository-defined tiered StorageClasses explicitly use **`reclaimPolicy: Delete`**. Releasing their PV through PVC deletion can delete the underlying volume; no-prune does not turn them into `Retain` volumes. Inspect the actual PV policy before deleting a claim. The default chart-generated class is not defined in `storageclasses.yaml`; inspect its rendered/live policy rather than assuming protection.
- No-prune does not block direct Kubernetes or Longhorn deletion, schema migrations, or destructive updates to resources that remain desired.
- The parent Application carries `resources-finalizer.argocd.argoproj.io`. Do not treat disabling automated prune as disabling Application-deletion cascades.
- Replication does not replace off-volume backups, and a local snapshot should not be treated as an independent MinIO copy.

## Safe upgrades and restore-based rollback

### Storage chart convergence

Keep `preUpgradeChecker.jobEnabled: false`; the [troubleshooting guide](../../docs/troubleshooting.md#longhorn-helm-sync-attempts-a-downgrade) records the chart's instruction to disable this hook for GitOps installations. Disabling the hook is not permission to force a downgrade.

Before retrying a failed `longhorn-pre-upgrade` operation, compare desired revision with deployment history and the live chart version:

```bash
kubectl -n argocd get application longhorn-helm \
  -o jsonpath='{.spec.source.targetRevision}{"\n"}{range .status.history[*]}{.deployedAt}{"\t"}{.revision}{"\n"}{end}'
```

An exact pin below an already deployed version requests a downgrade. The documented incident had `1.12.1` running before a stale `1.12.0` pin reconciled; the history established the downgrade trigger, but the hook's internal error was no longer retained. Correct Git to the deliberately selected convergent version, preserve both no-prune policies, and let ArgoCD reconcile.

A historical `operationState: Failed` can remain even after resources are `Synced` and `Healthy`. Only after verifying desired, live, and rendered versions agree, request a no-prune sync of that matching revision:

```bash
argocd app sync longhorn-helm \
  --app-namespace argocd \
  --revision <matching-revision>
```

### Controlled volume-engine upgrades

A chart upgrade does not prove that volume engines have converged. Inspect `volumes.longhorn.io` `status.currentImage` and `engineimages.longhorn.io` reference counts. The [engine runbook](../../docs/troubleshooting.md#longhorn-engines-stay-on-old-images-after-an-upgrade) records engines remaining on older images through several chart upgrades.

The chart now declares `concurrentAutomaticEngineUpgradePerNodeLimit: 1`, allowing one automatic engine upgrade per node at a time. The live Longhorn Setting `concurrent-automatic-engine-upgrade-per-node-limit` must also be above `0`; changing Helm `defaultSettings` does **not** establish that an existing installation's Setting changed. Verify it and, when applying this policy to an existing install, set it directly as the runbook requires:

```bash
kubectl -n longhorn-system patch settings.longhorn.io \
  concurrent-automatic-engine-upgrade-per-node-limit --type merge -p '{"value":"1"}'
```

For a deliberate manual upgrade of an attached **V1-engine** volume, select the compatible target image, patch one volume, and wait for healthy robustness and every replica to run that image before moving to the next:

```bash
kubectl -n longhorn-system patch volumes.longhorn.io <pvc-...> --type merge \
  -p '{"spec":{"image":"docker.io/longhornio/longhorn-engine:<version>"}}'
kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume=<pvc-...> \
  -o custom-columns=N:.metadata.name,IMG:.status.currentImage,STATE:.status.currentState
```

The runbook's 2026-12-07 observation of roughly five seconds per upgrade without pod restarts is historical, not a timing or availability guarantee. Delete an old `engineimages.longhorn.io` only after its **`refCount` is `0`**; chart convergence alone is not a cleanup gate.

### Application schema migrations

Before an upgrade that changes on-disk schema, format, or layout, take a manual Longhorn snapshot and verify readiness. **Reverting a chart version does not revert the database schema.** The documented rollback model is to revert the version bump **and restore the volume from the pre-migration snapshot**, not simply restart the older binary against migrated data.

Every persistent-data migration escalates in [Major Review](../workflows/major-review.md), including an additive migration that appears safe. The `data_migration` check in the [review rubric](../../.github/major-review.md) must be `triggered`: CI cannot establish whether a current snapshot or completed scheduled backup exists. A person must take and verify the pre-upgrade snapshot **before merging**, because merging an auto-synced Application promotes the change. The decision gate rejects a `safe` verdict when any check is triggered or unknown; its [offline tests](../../major-review/test/offline.test.ts) exercise that rule, not actual backup readiness.

Use the authoritative [Pre-Upgrade Snapshots procedure](../../docs/backup-storage.md#pre-upgrade-snapshots) for the Snapshot manifest, PVC-to-volume lookup, `.status.readyToUse` check, tracking table, and eventual deletion command. Keep that procedure as the single runbook rather than duplicating commands here.

The backup guide describes running-pod snapshots as crash-consistent and acceptable for its SQLite example; this is not a general application-consistency guarantee. For other applications, establish the required quiescing or database backup procedure before changing schema. These manual Snapshot objects are outside ArgoCD management. Record them and remove them only after the upgraded application has run cleanly under normal load.

The guide's recorded inventory includes the following dated recovery points, **not a guarantee of current availability**:

| Snapshot | Recorded volume | Created | Recorded cleanup gate |
|---|---|---|---|
| `phoenix-pre-v22-20261130` | `phoenix-helm-data-pvc` | 2026-11-30 | Phoenix 22 stable |
| `pre-upgrade-20261207-358661b2` | `phoenix-helm-data-pvc` | 2026-12-07 | Talos 1.14.7 / K8s 1.36.2 roll stable |
| `pre-upgrade-20261207-f2cc3a43` | `anthropic-oauth-credentials` | 2026-12-07 | Talos 1.14.7 / K8s 1.36.2 roll stable |
| `phoenix-pre-v23-20261219` | `phoenix-helm-data-pvc` | 2026-12-19 | Phoenix 23 stable |

The guide also records completed Longhorn backups of the same names for the two `pre-upgrade-20261207-*` snapshots and `phoenix-pre-v23-20261219`. Those are off-cluster copies and survive deleting the local snapshots. Delete the corresponding `backups.longhorn.io` separately only when those restore points are no longer wanted. Do not generalize that recorded completion to all snapshots or to current Phoenix recurring coverage.

The older `phoenix-pre-v21-20261030` is no longer listed. Check live `readyToUse`, backup availability, and restore compatibility before relying on any recorded point; the table is neither a live inventory nor a tested restore, and a passed target date alone is not a deletion gate.

The repository documents the snapshot primitive and restore-based rollback requirement, not a complete tested MinIO disaster-recovery procedure. Confirm recovery-point visibility, restore compatibility, and application correctness before declaring recovery complete.

## Maintenance and validation gates

Longhorn instance-manager PDBs selecting one healthy pod with zero allowed voluntary disruptions are [expected storage protection](../../docs/troubleshooting.md#radar-reports-longhorn-pdbs-blocking-evictions), not an active workload failure. Do not relax them to silence Radar. Before a node drain, verify volume and replica health and follow Longhorn's controlled maintenance procedure; a blocked eviction is a gate to investigate.

<!-- openwiki: broken internal link [../testing/validation-gates.md#repository-outages-affect-the-whole-gate] heading anchor "repository-outages-affect-the-whole-gate" does not exist in "../testing/validation-gates.md". Fix the href or restore the target, then delete this comment. -->
Run `mise run ci` for repository checks. The [GitOps validator](../../scripts/validate-gitops.sh) renders exact-pinned single-source chart Applications under `apps/` with committed `valuesObject` and inline `values`; it fails on floating revisions or nonempty Helm `valueFiles` or `parameters`. It includes CRDs, skips Helm tests, and runs strict kubeconform with missing schemas ignored. `KUBERNETES_VERSION` defaults to `1.36.0` for rendering and schema checks, not live-cluster discovery. With `RENDER_DIR`, the script exports validated per-Application renders for inspection or Major Review diffs. A failed chart download can stop this all-chart gate even when the change does not touch that chart; see [Validation Gates](../testing/validation-gates.md#repository-outages-affect-the-whole-gate) for download failures. A passing gate does not prove admission, reconciliation, recurring-job semantics, MinIO connectivity, runtime health, or restoration.

For a storage or backup change, gather evidence in order:

1. **Inspect intent.** Inspect the chart-generated default StorageClass and workload PVCs in the relevant renders. Review the standalone tiered StorageClasses and RecurringJobs separately, since the chart validator does not render them. A StorageClass selector is provisioning intent, not evidence about an existing volume.
2. **Verify live enrollment.** Trace the PVC to its bound PV and Longhorn Volume. Check replica health and the volume's recurring-job group labels. Test a newly provisioned tiered PVC and preserve compatibility for existing short and `backup-<tier>` labels; do not create duplicate jobs. After a rebuild, reapply the documented labels to the appropriate volumes. A reconstructed GitOps control plane does not restore workload data by itself.
3. **Verify backup completion.** Check ExternalSecret readiness, endpoint configuration, and Tailscale egress. Confirm the volume's `status.lastBackupAt` advances after its next scheduled run and verify a completed backup record at the destination. Repeat after a rebuild; a declared cron or an enabled label does not prove successful transfer.
4. **Test the restore.** Restore a backup into a safe target and check application read/write behavior before relying on the recovery plan. A completed backup is not a tested restore; the manifests establish neither a restore-test result nor a guaranteed RPO/RTO.

For broader triage and promotion context, see [Bootstrap and triage](bootstrap-and-triage.md), [Reconciliation](../architecture/reconciliation.md), and [Application changes](../workflows/application-changes.md).
