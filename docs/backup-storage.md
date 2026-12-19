# Backup Storage

Longhorn volumes back up to MinIO S3 on TrueNAS Scale via Tailscale.

## Infrastructure

| Component | Location |
|-----------|----------|
| MinIO | TrueNAS Scale (`truenas-scale.tailfb3ea.ts.net:9000`) |
| Bucket | `longhorn-backups` |
| Connectivity | Tailscale egress Service |

## Credentials

Stored in Infisical under `/longhorn` path, synced via ExternalSecret:

- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`
- `AWS_ENDPOINTS` (includes protocol and port)

## IAM Policy

Bucket and object operations are scoped to `longhorn-backups`. The policy also
allows global bucket listing for S3 client compatibility. See
`minio-config/longhorn-backups-policy.json`.

## Backup Tiers

| Tier | Cron | Retention | Use Case |
|------|------|-----------|----------|
| critical | `0 */4 * * *` | 42 (7 days) | Databases, stateful apps |
| important | `0 2 * * *` | 14 (14 days) | User data, configs |
| standard | `0 3 * * 0` | 4 (4 weeks) | Logs, replaceable data |

## Volume Tier Assignments

Current PVC→tier mapping (label these after cluster rebuild):

| Namespace | PVC | Tier |
|-----------|-----|------|
| homarr | homarr-database | critical |
| netdata | netdata-parent-database | standard |
| netdata | netdata-parent-alarms | standard |
| netdata | netdata-k8s-state-varlib | standard |
| phoenix | phoenix-helm-data-pvc | critical |
| anthropic-oauth-proxy | anthropic-oauth-credentials | important |

### Labeling Existing Volumes

Longhorn volumes require labels directly (not PVCs). After cluster rebuild,
get volume names and apply labels per the mapping above:

```bash
# Get volume name from PVC
kubectl get pvc <pvc-name> -n <namespace> -o jsonpath='{.spec.volumeName}'

# Label volume for tier
kubectl label volumes.longhorn.io <volume-name> -n longhorn-system \
  recurring-job-group.longhorn.io/<tier>=enabled
```

## StorageClasses for New Volumes

Tiered StorageClasses assign a recurring-job group to new volumes via
`recurringJobSelector` with `isGroup: true`. Longhorn turns that into the
volume label `recurring-job-group.longhorn.io/backup-<tier>=enabled` — a
*group* name, not the job name. Each RecurringJob therefore declares two
groups for the same schedule: the short `<tier>` group used by manual labels
and the `backup-<tier>` group used by the StorageClasses. Longhorn backs up a
volume once per run even if it matches both. Do not remove either group:
volumes in the cluster carry both forms (e.g. `radar/radar` via
`longhorn-standard`). StorageClass parameters are immutable, so fix selector
mismatches on the job side rather than by recreating classes.

Verify enrollment on the Longhorn volume, not the StorageClass: check its
`recurring-job-group.longhorn.io/*` label and that `status.lastBackupAt`
advances after the tier's next scheduled run.

| StorageClass | Backup Tier |
|--------------|-------------|
| `longhorn-critical` | Every 4 hours, 7-day retention |
| `longhorn-important` | Daily, 14-day retention |
| `longhorn-standard` | Weekly, 4-week retention |
| `longhorn` (default) | No automatic backups |

Use in PVC spec:

```yaml
spec:
  storageClassName: longhorn-critical
```

## Pre-Upgrade Snapshots

Take a manual Longhorn snapshot before any upgrade that migrates an app's
on-disk schema (for example, a Phoenix major on its single SQLite database).
Reverting the chart in Git does not undo a migration. Rollback means reverting
the bump and restoring the volume from the snapshot. This matters most for
volumes with no backup tier, where the snapshot is the only copy.

Major Review (`docs/architecture.md`) escalates every major that migrates
persistent data, because it runs in CI and cannot confirm that a snapshot or a
completed scheduled backup exists. Take this snapshot before merging those.

```bash
VOL=$(kubectl -n <ns> get pvc <pvc> -o jsonpath='{.spec.volumeName}')
cat <<EOF | kubectl apply -f -
apiVersion: longhorn.io/v1beta2
kind: Snapshot
metadata:
  name: <app>-pre-<version>-<yyyymmdd>
  namespace: longhorn-system
spec:
  volume: ${VOL}
  createSnapshot: true
EOF
kubectl -n longhorn-system get snapshots.longhorn.io <name> \
  -o jsonpath='{.status.readyToUse}'
```

A snapshot taken while the pod runs is crash-consistent, which is acceptable
for SQLite. These Snapshot objects are not managed by ArgoCD. Delete them once
the upgraded version has run cleanly under normal load, and record outstanding
ones below so they do not accumulate.

| Snapshot | Volume | Created | Delete after |
|----------|--------|---------|--------------|
| `phoenix-pre-v22-20261130` | phoenix-helm-data-pvc | 2026-11-30 | Phoenix 22 stable |
| `pre-upgrade-20261207-358661b2` | phoenix-helm-data-pvc | 2026-12-07 | Talos 1.14.7 / K8s 1.36.2 roll stable |
| `pre-upgrade-20261207-f2cc3a43` | anthropic-oauth-credentials | 2026-12-07 | Talos 1.14.7 / K8s 1.36.2 roll stable |
| `phoenix-pre-v23-20261219` | phoenix-helm-data-pvc | 2026-12-19 | Phoenix 23 stable |

The two `pre-upgrade-20261207-*` snapshots and `phoenix-pre-v23-20261219`
also have a completed Longhorn backup of the same name on the backup target.
That backup is an off-cluster copy and survives deleting the snapshot; delete
it separately
(`backups.longhorn.io`) only when the restore point is no longer wanted.

```bash
kubectl -n longhorn-system delete snapshots.longhorn.io <name>
```

## GitOps Files

| File | Purpose |
|------|---------|
| `apps/longhorn/application.yaml` | Helm values (includes BackupTarget config) |
| `apps/longhorn/externalsecret.yaml` | MinIO credentials from Infisical |
| `apps/longhorn/minio-egress.yaml` | Tailscale egress Service |
| `apps/longhorn/recurringjobs.yaml` | Backup schedules (3 tiers) |
| `apps/longhorn/storageclasses.yaml` | Tiered StorageClasses |
