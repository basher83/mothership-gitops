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

# Fails the first FAILS pulls. template rejects anything but one archive.
cat > "${work}/bin/helm" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == pull ]]; then
  echo pull >> "${CALLS}"
  if (( $(grep -c pull "${CALLS}") <= FAILS )); then
    echo "context deadline exceeded" >&2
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

# check <name> <failed pulls> <render fails> <exit code> <pulls> <templates>
check() {
  local calls="${work}/calls-$2-$3" code=0 got
  : > "${calls}"
  (cd "${work}/repo" && PATH="${work}/bin:${PATH}" CALLS="${calls}" FAILS="$2" \
    RENDER_FAILS="$3" bash "${script}") > "${work}/log" 2>&1 || code=$?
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
