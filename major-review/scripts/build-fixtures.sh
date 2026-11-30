#!/usr/bin/env bash
# Regenerate each case's fixtures the way the Major Review workflow gathers
# them: render every exact-pinned chart at base and head with
# scripts/validate-gitops.sh (RENDER_DIR) and `diff -ru`, and take Chart.yaml
# at both versions with `helm show chart`. Needs helm, kubeconform and yq
# (mise install) and network access to the chart repositories.
set -euo pipefail

package_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(git -C "${package_dir}" rev-parse --show-toplevel)"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

jq -c '.[] | select(.fixturesFrom | not)' "${package_dir}/cases/cases.json" | while IFS= read -r case_json; do
  id="$(jq -r .id <<< "${case_json}")"
  file="$(jq -r .applicationFile <<< "${case_json}")"
  out="${package_dir}/fixtures/${id}"
  mkdir -p "${out}"
  # Read the chart identity from HEAD, the same tree that is archived and rendered.
  chart="$(git -C "${repo_root}" show "HEAD:${file}" | yq -r '.spec.source.chart')"
  repo_url="$(git -C "${repo_root}" show "HEAD:${file}" | yq -r '.spec.source.repoURL')"
  for side in base head; do
    version="$(jq -r "if \"${side}\" == \"base\" then .from else .to end" <<< "${case_json}")"
    tree="${work}/${id}/${side}"
    mkdir -p "${tree}"
    git -C "${repo_root}" archive HEAD | tar -x -C "${tree}"
    [[ "$(grep -c 'targetRevision:' "${tree}/${file}")" == 1 ]] || { echo "${file}: expected exactly one targetRevision" >&2; exit 1; }
    sed -i.bak -E "s/(targetRevision:).*/\1 ${version}/" "${tree}/${file}" && rm "${tree}/${file}.bak"
    git -C "${tree}" init -q # validate-gitops.sh resolves the repo root through git
    (cd "${tree}" && RENDER_DIR="${work}/${id}/render/${side}" bash scripts/validate-gitops.sh > /dev/null)
    if [[ "${repo_url}" == http://* || "${repo_url}" == https://* ]]; then
      helm show chart --version "${version}" --repo "${repo_url}" "${chart}" > "${out}/chart-${side}.yaml" 2> /dev/null
    else
      helm show chart --version "${version}" "oci://${repo_url#oci://}/${chart}" > "${out}/chart-${side}.yaml" 2> /dev/null
    fi
  done
  # Same paths the workflow diffs, without the timestamps, so fixtures are stable.
  # Trailing whitespace is dropped because the repository's pre-commit hook strips it.
  # diff exits 1 when the trees differ; anything above 1 is a failed comparison.
  (cd "${work}/${id}/render" && { command diff -ru base head || rc=$?; [[ "${rc:-0}" -le 1 ]] || exit "${rc}"; }) \
    | sed -E -e 's#^(diff -ru) base/(.*) head/(.*)#\1 /tmp/render/base/\2 /tmp/render/head/\3#' \
      -e 's#^(---|\+\+\+) (base|head)/([^[:space:]]+).*#\1 /tmp/render/\2/\3#' \
      -e 's/[[:space:]]+$//' > "${out}/chart.diff"
  for chart_file in "${out}"/chart-*.yaml; do
    # No trailing whitespace and exactly one final newline, as pre-commit wants.
    printf '%s\n' "$(sed -E 's/[[:space:]]+$//' "${chart_file}")" > "${chart_file}.tmp" && mv "${chart_file}.tmp" "${chart_file}"
  done
  echo "${id}: $(wc -l < "${out}/chart.diff" | tr -d ' ') diff lines, appVersion $(yq -r .appVersion "${out}/chart-base.yaml") -> $(yq -r .appVersion "${out}/chart-head.yaml")"
done
