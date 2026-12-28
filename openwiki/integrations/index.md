# Files

- [Radar access, authority, and persistent timeline](radar.md) - Radar's shared tailnet UI and MCP service, broad cluster-wide reads including Secrets, separate get-only ArgoCD token, and persistent SQLite timeline. Explains independent automated reconciliation paths and capability-specific validation.
- [Infisical and External Secrets ownership](secrets.md) - How scoped Infisical stores deliver credentials through External Secrets Operator to chart consumers, and how ArgoCD preserves operator ownership and stable encryption keys.
- [Tailnet ingress, egress, DNS, and CI access](tailscale-networking.md) - How Tailscale serves tailnet-only UIs, connects workloads to tailnet hosts through DNS, and provides secondary Kubernetes API access. Explains operator ownership, external policy and live checks, and the CI boundary between Major Review's local model route and the delegated OpenWiki workflow.
