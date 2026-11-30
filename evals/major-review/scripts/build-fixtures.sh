#!/usr/bin/env bash
# Regenerate fixtures/<case>/chart.diff the way the Major Review workflow does:
# render every exact-pinned chart at base and head with
# scripts/validate-gitops.sh (RENDER_DIR), then `diff -ru`. Needs helm,
# kubeconform and yq (mise install) and network access to the chart repos.
set -euo pipefail

eval_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(git -C "${eval_dir}" rev-parse --show-toplevel)"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

jq -c '.[] | select(.chartDiff == "render" and (.chartDiffFrom | not))' "${eval_dir}/cases/cases.json" | while IFS= read -r case_json; do
  id="$(jq -r .id <<< "${case_json}")"
  file="$(jq -r .applicationFile <<< "${case_json}")"
  out="${eval_dir}/fixtures/${id}/chart.diff"
  mkdir -p "$(dirname "${out}")"
  for side in base head; do
    version="$(jq -r "if \"${side}\" == \"base\" then .from else .to end" <<< "${case_json}")"
    tree="${work}/${id}/${side}"
    mkdir -p "${tree}"
    git -C "${repo_root}" archive HEAD | tar -x -C "${tree}"
    [[ "$(grep -c 'targetRevision:' "${tree}/${file}")" == 1 ]] || { echo "${file}: expected exactly one targetRevision" >&2; exit 1; }
    sed -i.bak -E "s/(targetRevision:).*/\1 ${version}/" "${tree}/${file}" && rm "${tree}/${file}.bak"
    git -C "${tree}" init -q # validate-gitops.sh resolves the repo root through git
    (cd "${tree}" && RENDER_DIR="${work}/${id}/render/${side}" bash scripts/validate-gitops.sh > /dev/null)
  done
  # Same paths the workflow diffs, without the timestamps, so fixtures are stable.
  # Trailing whitespace is dropped because the repository's pre-commit hook strips it.
  (cd "${work}/${id}/render" && command diff -ru base head || true) \
    | sed -E -e 's#^(diff -ru) base/(.*) head/(.*)#\1 /tmp/render/base/\2 /tmp/render/head/\3#' \
      -e 's#^(---|\+\+\+) (base|head)/([^[:space:]]+).*#\1 /tmp/render/\2/\3#' \
      -e 's/[[:space:]]+$//' > "${out}"
  echo "${id}: $(wc -l < "${out}" | tr -d ' ') diff lines"
done
