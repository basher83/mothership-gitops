# Files

- [ArgoCD reconciliation and ownership](reconciliation.md) - How bootstrap, root, directory parents, and chart Applications divide reconciliation, scoped wave ordering, controller ownership, and deployment promotion. Explains self-management rollout risks and the separate deletion boundaries of pruning, finalizers, storage reclamation, and backups.
- [Stateful workloads and observability services](workload-services.md) - Configuration ownership, persistent state, secrets, network dependencies, and upgrade hazards for Homarr, Netdata, Phoenix, and the externally owned Anthropic OAuth proxy. Separates committed configuration from historical observations and planned cross-repository authorization controls.
