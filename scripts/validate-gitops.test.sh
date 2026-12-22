#!/usr/bin/env bash
# Offline tests for chart downloads in validate-gitops.sh. Stubs stand in for
# helm, kubeconform and sleep; rg and yq are real.
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/validate-gitops.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/validate-gitops-test.XXXXXX")"
trap 'rm -rf -- "${work}"' EXIT

mkdir -p "${work}/bin" "${work}/repo/apps/one" "${work}/repo/apps/two"
git -C "${work}/repo" init -q

# Two Applications share a name but use different charts.
for chart in one two; do
  cat > "${work}/repo/apps/${chart}/application.yaml" <<YAML
kind: Application
metadata:
  name: same-name
spec:
  source:
    repoURL: https://charts.example.test
    chart: ${chart}
    targetRevision: 1.0.0
  destination:
    namespace: default
YAML
done

# Fails the first FAILS pulls with PULL_ERROR, or hangs if it is "hang".
# template rejects anything but one archive.
cat > "${work}/bin/helm" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == pull ]]; then
  echo pull >> "${CALLS}"
  if (( $(grep -c pull "${CALLS}") <= FAILS )); then
    [[ "${PULL_ERROR}" == hang ]] && exec /bin/sleep 20
    echo "${PULL_ERROR}" >&2
    exit 1
  fi
  touch "${*: -1}/$4-1.0.0.tgz"
else
  echo template >> "${CALLS}"
  [[ "$3" == *.tgz && "$4" != *.tgz && "${RENDER_FAILS:-0}" == 0 ]]
fi
STUB
printf '#!/usr/bin/env bash\n' > "${work}/bin/kubeconform"
printf '#!/usr/bin/env bash\n' > "${work}/bin/sleep"
chmod +x "${work}/bin/"*

# check <name> <failed pulls> <render fails> <exit code> <pulls> <templates> [pull error]
check() {
  local calls="${work}/calls-$2-$3" code=0 got
  : > "${calls}"
  (cd "${work}/repo" && PATH="${work}/bin:${PATH}" CALLS="${calls}" FAILS="$2" \
    RENDER_FAILS="$3" PULL_ERROR="${7:-context deadline exceeded}" \
    CHART_DOWNLOAD_BUDGET="${BUDGET:-300}" bash "${script}") > "${work}/log" 2>&1 || code=$?
  got="exit=${code} pulls=$(grep -c pull "${calls}" || true) templates=$(grep -c template "${calls}" || true)"
  if [[ "${got}" != "exit=$4 pulls=$5 templates=$6" ]]; then
    echo "FAIL $1: got ${got}, want exit=$4 pulls=$5 templates=$6" >&2
    cat "${work}/log" >&2
    exit 1
  fi
  echo "ok   $1"
}

check "two Applications with one name render separately" 0 0 0 2 2
check "a download that fails twice then succeeds passes" 2 0 0 4 2
check "a download that fails 3 times fails the gate" 3 0 1 3 0
check "a render error fails without a retry" 0 1 1 1 1

# Error text from Helm 4.3.3 against real repositories.
check "a missing HTTP chart version fails without a retry" 3 0 1 1 0 \
  'Error: chart "one" version "1.0.0" not found in https://charts.example.test repository'
check "a missing HTTP index fails without a retry" 3 0 1 1 0 \
  'Error: looks like "https://charts.example.test" is not a valid chart repository or cannot be reached: failed to fetch https://charts.example.test/index.yaml : 404 Not Found'
check "a missing OCI chart fails without a retry" 3 0 1 1 0 \
  'Error: failed to perform "FetchReference" on source: charts.example.test/one:1.0.0: not found'
check "an unresolved host is retried" 2 0 0 4 2 \
  'Error: Get "https://charts.example.test/index.yaml": dial tcp: lookup charts.example.test: no such host'

BUDGET=2 check "a hung download is stopped at the budget" 3 0 1 1 0 hang
if ! grep -q "2 s download budget" "${work}/log"; then
  echo "FAIL a hung download names the budget in its error" >&2
  cat "${work}/log" >&2
  exit 1
fi
