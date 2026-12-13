# Files

- [Radar access, authority, and persistent timeline](radar.md) - Radar's shared tailnet UI and MCP request path, broad cluster-wide read authority including Secret values, separate get-only ArgoCD credential, and SQLite timeline. Explains promotion gates and capability-specific validation.
- [Infisical and External Secrets ownership](secrets.md) - How scoped Infisical stores deliver credentials through External Secrets Operator to chart consumers, and how ArgoCD preserves operator ownership and stable encryption keys.
- [Tailnet ingress, egress, DNS, and CI access](tailscale-networking.md) - How Tailscale exposes cluster UIs, connects pods to tailnet hosts through DNS, and joins CI runners to distinct model endpoints. Covers operator credential ownership and the independent application, Kubernetes administration, and cluster-internal authorization boundaries.
