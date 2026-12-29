#!/usr/bin/env bash
# Offline tests for chart and schema downloads in validate-gitops.sh. Stubs stand in for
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
# Fails the first SCHEMA_FAILS runs, printing SCHEMA_ERROR after SCHEMA_SECONDS.
cat > "${work}/bin/kubeconform" <<'STUB'
#!/usr/bin/env bash
echo validate >> "${CALLS}"
if (( $(grep -c validate "${CALLS}") <= ${SCHEMA_FAILS:-0} )); then
  /bin/sleep "${SCHEMA_SECONDS:-0}"
  echo "${SCHEMA_ERROR}"
  echo "Summary: 2 resources found in 1 file - Valid: 0, Invalid: 0, Errors: 2, Skipped: 0"
  exit 1
fi
STUB
cat > "${work}/bin/sleep" <<'STUB'
#!/usr/bin/env bash
echo "sleep $1" >> "${CALLS}"
STUB
chmod +x "${work}/bin/"*

# check <name> <failed pulls> <render fails> <exit code> <pulls> <templates> [pull error]
check() {
  local calls="${work}/calls-$2-$3" code=0 got
  : > "${calls}"
  (cd "${work}/repo" && PATH="${work}/bin:${PATH}" CALLS="${calls}" FAILS="$2" \
    RENDER_FAILS="$3" PULL_ERROR="${7:-context deadline exceeded}" \
    DOWNLOAD_BUDGET="${BUDGET:-300}" bash "${script}") > "${work}/log" 2>&1 || code=$?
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

# check_schema <name> <failed validations> <exit code> <validations> <waits> <error>
check_schema() {
  local calls="${work}/calls-schema" code=0 got
  : > "${calls}"
  (cd "${work}/repo" && PATH="${work}/bin:${PATH}" CALLS="${calls}" FAILS=0 \
    SCHEMA_FAILS="$2" SCHEMA_ERROR="$6" DOWNLOAD_BUDGET="${BUDGET:-300}" \
    bash "${script}") > "${work}/log" 2>&1 || code=$?
  got="exit=${code} validations=$(grep -c validate "${calls}" || true) waits=$(sed -n 's/^sleep //p' "${calls}" | xargs)"
  if [[ "${got}" != "exit=$3 validations=$4 waits=$5" ]]; then
    echo "FAIL $1: got ${got}, want exit=$3 validations=$4 waits=$5" >&2
    cat "${work}/log" >&2
    exit 1
  fi
  echo "ok   $1"
}

# Error text from kubeconform 0.8.0, with the URL shortened: a Fast Gate log
# (run 52232768742), then two answers its own HTTP client does not retry.
refused='one.yaml - StatefulSet one failed validation: failed downloading schema at https://schemas.example.test/statefulset-apps-v1.json: Get "https://schemas.example.test/statefulset-apps-v1.json": GET https://schemas.example.test/statefulset-apps-v1.json giving up after 3 attempt(s)'
status408='one.yaml - ConfigMap one failed validation: error while downloading schema at https://schemas.example.test/configmap-v1.json - received HTTP status 408'
cut_off='one.yaml - ConfigMap one failed validation: failed parsing schema from https://schemas.example.test/configmap-v1.json: unexpected EOF'
invalid="one.yaml - Service one is invalid: problem validating schema. Check JSON formatting: jsonschema validation failed with 'https://schemas.example.test/service-v1.json#' - at '/spec': additional properties 'portz' not allowed"

check_schema "a schema refused twice then served passes" 2 0 4 "15 30" "${refused}"
check_schema "a schema answered with HTTP 408 then served passes" 1 0 3 "15" "${status408}"
check_schema "a schema cut off then served passes" 1 0 3 "15" "${cut_off}"
check_schema "a schema refused 4 times fails the gate" 4 1 4 "15 30 60" "${refused}"
if ! grep -qF "${refused}" "${work}/log"; then
  echo "FAIL a schema refused 4 times shows kubeconform's error" >&2
  cat "${work}/log" >&2
  exit 1
fi
check_schema "an invalid manifest fails without a retry" 1 1 1 "" "${invalid}"
check_schema "an invalid manifest beside a refused schema fails without a retry" 1 1 1 "" \
  "${refused}"$'\n'"${invalid}"

# The 15 s wait fits 17 s on its own, but not after the 2 s already spent.
BUDGET=17 SCHEMA_SECONDS=2 check_schema "a schema retry does not wait past the budget" 1 1 1 "" "${refused}"
if ! grep -q "17 s download budget" "${work}/log"; then
  echo "FAIL a stopped schema retry names the budget in its error" >&2
  cat "${work}/log" >&2
  exit 1
fi
