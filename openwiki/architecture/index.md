# Files

- [ArgoCD reconciliation and ownership](reconciliation.md) - How bootstrap hands off to the root, directory, and chart Applications; how waves and field ownership affect reconciliation; and when Git changes request a rollout. Explains self-management recovery and the separate deletion boundaries of pruning, finalizers, storage reclamation, and backups.
- [Stateful workloads and observability services](workload-services.md) - Configuration ownership, persistent state, secrets, network dependencies, and upgrade hazards for Homarr, Netdata, Phoenix, and the externally owned Anthropic OAuth proxy. Separates committed configuration from historical observations and planned cross-repository authorization controls.
