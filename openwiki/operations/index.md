# Files

- [Bootstrap, recovery, and reconciliation triage](bootstrap-and-triage.md) - Follow the canonical bootstrap and access checks, then distinguish Fast Gate failures from live reconciliation and workload problems. Recover self-managed ArgoCD by aligning Git and the live Applications before restoring its controller.
- [Longhorn durability, backup enrollment, and upgrades](storage-and-backups.md) - How PVCs use Longhorn storage and scheduled MinIO backups over Tailscale, with safeguards for deletion, upgrades, snapshots, and cluster rebuilds. Explains backup tier wiring and the limits of declarative configuration as recovery evidence.
