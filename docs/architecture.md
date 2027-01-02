# Architecture

How ArgoCD reconciles `talos-prod-01` after bootstrap. For bootstrap commands
see `README.md`. For adding applications see `adding-applications.md`.

## App of Apps

`bootstrap/bootstrap.yaml` installs the root Application, which points at
`apps/`. The root Application discovers all YAML under `apps/` — both
directories referenced by Application manifests in `root.yaml` and standalone
single-file Applications (e.g. `apps/anthropic-oauth-proxy.yaml`).

## Sync Waves

```text
Prereq:  Cilium CNI, External Secrets Operator, Longhorn, ArgoCD non-HA (Helm, see README)
Wave 2:  External Secrets stack
          - sub-wave 1: external-secrets-helm (CRDs + controller)
          - sub-wave 2: ClusterSecretStores (Infisical connection)
Wave 4:  Tailscale Operator + ArgoCD Ingress
          - sub-wave 0: DNSConfig (nameserver for ts.net resolution)
          - sub-wave 1: tailscale-operator-helm
          - sub-wave 5: coredns-tailscale (SSA patch for ts.net forwarding)
Wave 5:  Longhorn (storage) + Longhorn Ingress
Wave 6:  Netdata (monitoring) + Radar (Kubernetes UI and MCP)
Wave 7:  Homarr (dashboard)
Wave 8:  Anthropic OAuth Proxy (Kustomize from tailnet-microservices)
Wave 9:  Phoenix (LLM observability eval backend)
Wave 99: ArgoCD self-management (auto-sync; merge is the promotion)
```

Within a wave, ExternalSecrets use `sync-wave: "0"` so secrets exist before
the app that consumes them.

## Sync Policy Exceptions

Default policy is automated sync with `prune: true` and `selfHeal: true`,
plus `ServerSideApply=true`. Deviations are deliberate:

| Application | Deviation | Reason |
|---|---|---|
| `longhorn` | `prune: false` | Pruning storage resources risks data deletion |
| `longhorn-helm` (nested) | `prune: false` | Chart-owned CRDs and controllers — a chart revision that stops rendering a CRD would make it prune-eligible, and CRD deletion removes all CRs stored under it, taking down the storage control plane |
| `coredns-tailscale` | `prune: false`, `selfHeal: true` | ConfigMap must survive app removal; self-heal restores ts.net forwarding after Talos lifecycle events overwrite CoreDNS |
| `anthropic-oauth-proxy` | No automated sync | Cross-repo promotion gate — the app tracks `tailnet-microservices` `main`, whose CI does not gate manifest validity (bot tag-bump commits carry `[skip ci]`, and the manifests job does not block deploy). Manual sync is the deliberate promotion step; revisit an exact SHA pin once the proxy's refactor churn settles |

## Chart Versioning

Every chart Application is exact-pinned. Version bumps arrive as Renovate PRs
via the `argocd` manager (`renovate.json`), and `rangeStrategy: pin` re-pins
any range that slips in. The update policy varies by chart:

| Charts | Patch | Minor | Major |
|--------|-------|-------|-------|
| `homarr`, `netdata`, `tailscale-operator` | Auto-merge after 3 days | Auto-merge after 3 days, own group | Major Review |
| `phoenix` | Auto-merge | Monday review group | Major Review |
| `radar` | Review | Monday review group | Dashboard approval |
| `longhorn`, `external-secrets` | Review | Monday review group | Dashboard approval |
| `argo-cd` | Review | Monday review group | Dashboard approval |

The substrate pair never auto-merges because everything else transitively
depends on storage and secrets. Radar never auto-merges because its chart
couples the UI, MCP tool surface, generated ClusterRole, and SQLite storage
behavior. The three formerly floating charts auto-merge minors in a separate
group because Renovate only auto-merges a grouped PR when every update in it is
auto-mergeable, so a pending reviewed minor would otherwise block them. That
group sets `schedule: ["at any time"]` to override the Monday window it would
otherwise inherit from the review group's rule. With `prCreation: not-pending`
from the shared preset, a branch made inside the window could miss it before
its checks passed, then sit for a week with no PR while holding one of the
three Renovate branch slots. With the other slots taken, every other
non-security update is rate-limited.

Lock file maintenance has the same trap: its weekly window ends before 4am on
Monday, so with `prCreation: not-pending` its branch could sit "Awaiting
Schedule" with no PR all week, holding a slot. `renovate.json` sets
`lockFileMaintenance.prCreation: immediate`, so the PR opens inside the window
and the run is kept (#156).

Major Review replaces the Dependency Dashboard checkbox for majors of the
other charts. Renovate opens the PR with the `major-review` label, and the
`Major Review` workflow renders the chart at both revisions and runs the
reviewer in `major-review/`. The harness gathers the material itself (commit
range, Git diff, rendered diff, `Chart.yaml` at both versions, pull request
text) and a model with read-only tools applies the four checks in
`.github/major-review.md`: rendered diff, manual steps and values keys, data
migrations (which always escalate), and whether the evidence is complete. It
comments its evidence. A `safe` verdict with all four checks clear merges the
PR after the required checks pass, unless the base branch has changed the
same Application since the reviewed commits. Any other outcome, including a
failed tailnet connection or a failed run, labels the PR `needs-human` and
assigns it to the operator. To rerun a review, remove and re-add the label.
Renovate can apply the label twice within seconds, with no removal between,
which starts two runs. A label cycle is the first `major-review` labeled event
after the label's last removal. Each verdict comment starts with a
`<!-- major-review cycle=<event id> -->` marker, and a run skips itself when
its cycle already has a verdict, so each cycle yields one review. The
no-verdict escalation from a failed run carries no marker, so re-running the
failed job reviews again.
The reviewer reaches Anthropic through the tailnet `anthropic-oauth-proxy`
(tag `tag:ci`, the `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE` secrets), so the
repository holds no model credential.

The reviewer's behavior is checked by a local, on-demand eval in the same
directory (see `major-review/README.md`). Rerun it with
`mise run eval:major-review` after changing `.github/major-review.md` or
anything under `major-review/src/reviewer/`.

For auto-synced Applications, merging the PR is the promotion step. That
includes `argo-cd`: `argocd-ha-helm` auto-syncs (with its parent `argocd-ha`),
so merging restarts ArgoCD itself. `argo-cd` therefore never auto-merges, and
a human merges at a time they can watch the rollout. If a sync breaks the
controller, nothing can sync it back: follow "ArgoCD Broken After an
argocd-ha-helm Sync" in [`troubleshooting.md`](troubleshooting.md). Why there
is no separate manual sync gate is recorded on
[#94](https://github.com/basher83/mothership-gitops/issues/94).

Renovate automerge relies on the repository-owned `Fast Gate` workflow. Its
`mise run ci` task preserves the pre-commit hygiene and YAML checks, validates
the Renovate and GitHub Actions schemas, lints the workflows and their shell
steps with arbitre and shellcheck (`.github/arbitre.yaml` sets the `correctness`
profile and requires a version comment on SHA-pinned actions; a branch comment
such as `# main` also passes, but the action's inputs are then not checked), then
renders every exact-pinned Helm Application with its committed values, and
validates the rendered resources and every manifest in `apps/` with
kubeconform. Custom resources are checked against the CRDs that those charts
render, so against the versions this repository deploys. The workflow runs on
`renovate/**` branch pushes so the inherited `prCreation: not-pending` policy
receives a repository-owned result before Renovate creates a PR. The render is
cluster-independent: it does not check the CRDs themselves, their CEL validation
rules, admission behavior, Argo reconciliation, or live runtime health. A chart
Application with a floating `targetRevision` fails the gate. A range would
re-resolve on every render, so a pull request could test a different version
than the one ArgoCD deploys, and it would upgrade without a Renovate PR. Pin new
charts to an exact version, or to the live version when converting an existing
range.

The gate also fails, and names the file, when it can't render an Application
from its spec. An Application passes in two shapes: one `spec.source` with a
chart, rendered with its inline values, or one with a path in a Git repository
and no `helm` or `plugin` block. Everything else is refused, because its chart,
values or version would go unchecked (#227): `spec.sources`, a source hydrator,
a chart with a `plugin`, `kustomize` or `directory` block, and Helm
`valueFiles`, `parameters` or `fileParameters`. So is a path whose `repoURL` is
not `http(s)://`, `ssh://` or `user@host:`, because it may be a chart in an OCI
registry. So are any ApplicationSet, `kind: List` or `.jsonnet` file. A path in
Git is trusted: its manifests are checked only if they are in `apps/`, and a
chart there is not rendered.

`tailscale-operator`, `netdata`, `homarr`, and `argo-cd` floated on
major-version wildcards until 2026-11-07. Renovate cannot bump a wildcard, so
they upgraded unattended within their major. They were pinned to the versions
live at commit time so the cluster did not change. Pinning below the live
version would request a downgrade (see the Longhorn entry in
`troubleshooting.md`).

## Network Exposure

All web UIs are exposed via Tailscale Ingress only — no public exposure.
See `tailscale-networking.md` for ingress and egress patterns.

Radar is a deliberate single-operator exception to application-level ingress
authentication. Its UI and MCP endpoint share the `radar` Tailscale hostname
and the chart ServiceAccount: broad cluster-wide read is enabled, including
Secrets (needed for Radar's Helm release view), RBAC objects, and pod logs,
while Helm writes, pod exec, port-forward, `nodes/proxy`, and node mutations
are not. Tailnet access to Radar therefore implies read access to every Secret.
A NetworkPolicy admits the ClusterIP only from the operator-created Radar
Ingress proxy, preventing ordinary pods from bypassing Tailscale. The selected
chart, storage, access, upgrade, and validation contract is recorded in
[`../specs/radar-in-cluster.md`](../specs/radar-in-cluster.md).

Radar's canonical Git-rendered diffs use a separate ArgoCD local account with
only `applications get`. Its dedicated token flows from Infisical `/radar`
through ESO into the Radar Deployment and is pinned to the plain-HTTP
`argocd-ha-helm-server` cluster Service. The token grants no sync or mutation
authority and does not expand the chart ServiceAccount. Account and policy
changes deploy when merged, through `argocd-ha-helm`'s automated sync;
the Secret-backed Radar configuration follows Radar's normal automated sync.

Tailscale exposure does not make every cluster-internal route authorized. For
the credential-backed `anthropic-oauth-proxy`, tailnet membership is the
intended main-proxy boundary, while kubeconfig and Kubernetes RBAC through
port-forwarding are the intended admin boundary. The current source manifests
do not yet enforce those boundaries against ordinary cluster pods. The
selected design, evidence classification, cross-repository ownership, and
rollout gates are recorded in
[`../specs/oauth-proxy-boundary-remediation.md`](../specs/oauth-proxy-boundary-remediation.md).
This is planned work and must not be read as a claim that the findings are
remediated.

## Architecture Decisions

Consequential platform choices and their supersession history live in the
[ADR library](adrs/README.md). The active decision to keep the Tailscale API
server proxy as a standing secondary `kubectl` path is recorded in
[ADR-002](adrs/ADR-002-enable-tailscale-api-server-proxy.md).

## Repo Boundary

This repo owns everything ArgoCD reconciles onto the cluster. The Talos/Omni
substrate (cluster templates, machine classes, SideroLink, Cilium MTU
rationale) is owned by [Omni-Scale](https://github.com/basher83/Omni-Scale).
