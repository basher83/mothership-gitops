# Files

- [Adding, upgrading, and promoting applications](application-changes.md) - Plan application ownership, dependency waves, exact Helm chart pins, validation, review, and deployment promotion. Distinguish ordinary auto-sync and operator-timed ArgoCD merges from the external OAuth proxy's manual sync, and prepare rollback before deployment.
- [Major Review: evidence, verdicts, and merge safeguards](major-review.md) - Trace Renovate chart-major updates through deterministic evidence collection, a constrained model review, a fail-closed gate, and audited merge or human escalation. Includes implementation boundaries, operational entrypoints, and testing limits.
