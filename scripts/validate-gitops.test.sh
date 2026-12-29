#!/usr/bin/env bash
# Offline tests for validate-gitops.sh. Stubs stand in for helm and sleep; rg and yq are
# real. The download tests also stub kubeconform. The manifest tests use the real one.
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
# template rejects anything but one archive, and prints RENDERS/<chart>.yaml if it exists.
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
  [[ "$3" == *.tgz && "$4" != *.tgz && "${RENDER_FAILS:-0}" == 0 ]] || exit 1
  render="${RENDERS:-}/$(basename "$3" -1.0.0.tgz).yaml"
  if [[ -f "${render}" ]]; then cat "${render}"; fi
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

check_schema "a schema refused twice then served passes" 2 0 3 "15 30" "${refused}"
check_schema "a schema answered with HTTP 408 then served passes" 1 0 2 "15" "${status408}"
check_schema "a schema cut off then served passes" 1 0 2 "15" "${cut_off}"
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

# The manifest tests: real kubeconform, against CRDs that the stub charts render.
mkdir -p "${work}/real" "${work}/renders" "${work}/repo/apps/widget/.hidden"
cp "${work}/bin/helm" "${work}/bin/sleep" "${work}/real/"
# Reads built-in schemas from a folder instead of GitHub. It holds one, for Ingress.
KUBECONFORM="$(command -v kubeconform)"
export KUBECONFORM BUILTIN_SCHEMAS="${work}/builtin"
cat > "${work}/real/kubeconform" <<'STUB'
#!/usr/bin/env bash
args=()
for arg in "$@"; do
  if [[ "${arg}" == default ]]; then arg="${BUILTIN_SCHEMAS}/{{.ResourceKind}}.json"; fi
  args+=("${arg}")
done
exec "${KUBECONFORM}" "${args[@]}"
STUB
chmod +x "${work}/real/kubeconform"
mkdir -p "${BUILTIN_SCHEMAS}"
echo '{"properties": {"spec": {"properties": {"defaultBackend": {}}, "additionalProperties": false}}}' \
  > "${BUILTIN_SCHEMAS}/ingress.json"

# crd <group> <kind> <spec schema> <required>: v1 is served and v1alpha1 is not.
crd() {
  cat <<YAML
---
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: $2.$1
spec:
  group: $1
  names: {kind: $2}
  versions:
    - {name: v1alpha1, served: false, schema: {openAPIV3Schema: {type: object}}}
    - name: v1
      served: true
      schema:
        openAPIV3Schema:
          type: object
          required: [$4]
          properties:
            apiVersion: {type: string}
            kind: {type: string}
            metadata: {type: object}
            spec: $3
YAML
}
# A field may be named "properties", as in External Secrets' ClusterSecretStore.
crd example.test Widget '{type: object, required: [size, mode], properties: {
              mode: {type: string, default: a},
              size: {type: integer},
              properties: {type: object, additionalProperties: {type: string}},
              part: {type: object, properties: {name: {type: string}}},
              none: {type: object, nullable: true},
              filled: {type: object, required: [mode], properties: {mode: {type: string, default: a}}},
              free: {type: object, x-kubernetes-preserve-unknown-fields: true, properties: {name: {type: string}}}}}' spec \
  > "${work}/renders/one.yaml"
# The test repository's own Applications have no apiVersion yet.
crd argoproj.io Application '{type: object, x-kubernetes-preserve-unknown-fields: true}' "metadata, spec" \
  > "${work}/renders/two.yaml"
for chart in one two; do
  yq -i '.apiVersion = "argoproj.io/v1"' "${work}/repo/apps/${chart}/application.yaml"
done

widget='apiVersion: example.test/v1
kind: Widget
metadata:
  name: w
  annotations: {wave: "2"}
spec:
  size: 1
  properties: &map {any: thing}
  none: null
  filled: {}
  part: {name: ab}
  free: {name: a, unlisted: b}'

# check_manifest <name> <exit code> <text in the output> <manifest> [extra render of chart one]
check_manifest() {
  local code=0
  rm -rf "${work}/renders-now"
  cp -R "${work}/renders" "${work}/renders-now"
  printf '%s\n' "${5:-}" >> "${work}/renders-now/one.yaml"
  printf '%s\n' "$4" > "${work}/repo/apps/widget/${FILE:-widget.yaml}"
  (cd "${work}/repo" && PATH="${work}/real:${PATH}" CALLS="${work}/calls-manifest" FAILS=0 \
    RENDERS="${work}/renders-now" bash "${script}") > "${work}/log" 2>&1 || code=$?
  rm "${work}/repo/apps/widget/${FILE:-widget.yaml}"
  if [[ "${code}" != "$2" ]] || [[ "$(< "${work}/log")" != *"$3"* ]]; then
    echo "FAIL $1: got exit=${code}, want exit=$2 and: $3" >&2
    cat "${work}/log" >&2
    exit 1
  fi
  echo "ok   $1"
}

check_manifest "a valid custom resource passes" 0 "Valid: 3, Invalid: 0, Errors: 0, Skipped: 2" "${widget}"
check_manifest "a misspelled field fails" 1 "additional properties 'sizee' not allowed" "${widget/size:/sizee:}"
check_manifest "a misspelled nested field fails" 1 "additional properties 'namee' not allowed" \
  "${widget/name: ab/namee: ab}"
check_manifest "a field in an object that declares none fails" 1 "additional properties 'any' not allowed" \
  "${widget/none: null/none: *map}"
check_manifest "a missing required field fails" 1 "missing property 'size'" "${widget/size: 1/}"
check_manifest "a custom resource without its spec fails" 1 "missing property 'spec'" \
  '{apiVersion: example.test/v1, kind: Widget, metadata: {name: w}}'
check_manifest "a repeated field fails" 1 'key "size" already set in map' "${widget}"$'\n  size: 2'
check_manifest "a kind with a wrong capital fails" 1 "value must be 'Widget'" "${widget/Widget/widget}"
check_manifest "a manifest without a name fails" 1 "missing property 'name'" "${widget/name: w/}"
check_manifest "a manifest without metadata fails" 1 "missing property 'metadata'" \
  '{apiVersion: example.test/v1, kind: Widget, spec: {size: 1}}'
check_manifest "a misspelled metadata field fails" 1 "additional properties 'annotation' not allowed" \
  "${widget/annotations:/annotation:}"
check_manifest "an annotation that is not a string fails" 1 "got number, want string" "${widget/\"2\"/2}"
FILE=widget.yml check_manifest "a misspelled field in a .yml file fails" 1 \
  "additional properties 'sizee' not allowed" "${widget/size:/sizee:}"
FILE=../a.json check_manifest "a misspelled field in a .json file fails" 1 \
  "additional properties 'sizee' not allowed" "$(yq -o=json <<< "${widget/size:/sizee:}")"

# check_app <name> <exit code> <text in the output> <spec of an Application named a>
check_app() {
  check_manifest "$1" "$2" "$3" "{apiVersion: argoproj.io/v1, kind: Application, metadata: {name: a}, spec: $4}"
}
refused="apps/widget/widget.yaml: Application a"
git='repoURL: "https://git.example.test", path: k8s'
check_app "an Application with only a path passes" 0 "Valid: 3, Invalid: 0" "{source: {${git}}}"
check_app "an Application with a path and an empty chart passes" 0 "Valid: 3, Invalid: 0" \
  "{source: {chart: '', ${git}}}"
check_app "an Application that lost its chart fails" 1 "${refused}" "{source: {targetRevision: 1.0.0}}"
check_app "an Application with an empty chart fails" 1 "${refused}" '{source: {chart: ""}}'
check_app "an Application with a list of sources fails" 1 "${refused}" "{sources: [{chart: one}]}"
check_app "an Application with a source and a list of sources fails" 1 "${refused}" \
  "{source: {${git}}, sources: [{chart: one}]}"
check_app "an Application with a source hydrator fails" 1 "${refused}" \
  "{source: {${git}}, sourceHydrator: {drySource: {path: k8s}}}"
check_app "an Application with a chart and a path fails" 1 "${refused}" "{source: {chart: one, ${git}}}"
check_app "an Application with Helm values for a path fails" 1 "${refused}" "{source: {${git}, helm: {values: a}}}"
check_app "an Application with a path in an OCI registry fails" 1 "${refused}" \
  '{source: {repoURL: "oci://charts.example.test/one", path: .}}'
check_app "an Application with a path in an OCI registry without a scheme fails" 1 "${refused}" \
  "{source: {repoURL: charts.example.test, path: charts/one}}"
for tool in plugin kustomize directory; do
  check_app "an Application with a chart and a ${tool} fails" 1 "${refused}" "{source: {chart: one, ${tool}: {a: b}}}"
done
check_app "an Application whose source is a list fails" 1 "${refused}" "{source: [{chart: one}]}"
check_app "an Application with a plugin for a path fails" 1 "${refused}" "{source: {${git}, plugin: {name: a}}}"
for field in valueFiles parameters fileParameters; do
  check_app "an Application with Helm ${field} fails" 1 "${refused}" "{source: {chart: one, helm: {${field}: [a]}}}"
done
check_app "an Application with Helm valueFiles behind an alias fails" 1 "${refused}" \
  "{source: {chart: one, helm: {valuesObject: {b: &b [a]}, valueFiles: *b}}}"
for url in http://git.example.test/a ssh://git.example.test/a deploy@git.example.test:a/b.git; do
  check_app "an Application with a path in ${url} passes" 0 "Valid: 3, Invalid: 0" \
    "{source: {repoURL: \"${url}\", path: k8s}}"
done
check_app "an Application with a path in an OCI registry with a user fails" 1 "${refused}" \
  '{source: {repoURL: "oci://a@charts.example.test:5000/https://one", path: .}}'
check_app "an Application whose repoURL is a list fails" 1 "${refused}" "{source: {repoURL: [a], path: .}}"
FILE=.hidden/a.yaml check_app "an Application in a hidden folder fails" 1 \
  "apps/widget/.hidden/a.yaml: Application a" "{source: {}}"
FILE=a.jsonnet check_app "a .jsonnet file fails" 1 "apps/widget/a.jsonnet: the gate can't check" "{source: {${git}}}"
echo '.hidden/' > "${work}/repo/.ignore"
FILE=.hidden/a.yaml check_app "an Application in an ignored folder fails" 1 \
  "apps/widget/.hidden/a.yaml: Application a" "{source: {}}"
rm "${work}/repo/.ignore"
yq '.spec.source = {}' "${work}/repo/apps/one/application.yaml" > "${work}/repo/apps/three.yaml"
check_app "two such Applications are each named once" 1 "apps/three.yaml: Application same-name
apps/widget/widget.yaml: Application a
The gate" "{source: {}}"
mv "${work}/repo/apps/three.yaml" "${work}/three.yaml"
ln -s "${work}/three.yaml" "${work}/repo/apps/three.yaml"
check_manifest "an Application behind a symlink fails" 1 "apps/three.yaml: Application same-name" "${widget}"
rm "${work}/repo/apps/three.yaml"
check_manifest "an Application inside a List fails" 1 "apps/widget/widget.yaml: List a" \
  '{apiVersion: v1, kind: List, items: [{kind: Application, metadata: {name: a}, spec: {source: {chart: one}}}]}'
check_manifest "an ApplicationSet fails" 1 "apps/widget/widget.yaml: ApplicationSet a" \
  '{apiVersion: argoproj.io/v1, kind: ApplicationSet, metadata: {name: a}}'

check_manifest "a rendered chart that is not YAML fails" 1 "yaml" "${widget}" "}{"
check_manifest "a misspelled field in a built-in kind fails" 1 "additional properties 'defaultBackends' not allowed" \
  '{apiVersion: networking.k8s.io/v1, kind: Ingress, metadata: {name: i}, spec: {defaultBackends: {}}}'
check_manifest "a version that the chart no longer serves fails" 1 \
  "could not find schema for Widget" "${widget/v1/v1alpha1}"
check_manifest "a custom resource without a CRD fails" 1 \
  "could not find schema for Gadget" "${widget/Widget/Gadget}"
check_manifest "a rendered custom resource without a CRD fails, though a later chart shares its Application's name" 1 \
  "could not find schema for Gadget" "${widget}" "---
${widget/Widget/Gadget}"
check_manifest "a custom resource whose CRD version has no schema fails" 1 \
  "could not find schema for Gadget" "${widget/Widget/Gadget}" '---
kind: CustomResourceDefinition
spec: {group: example.test, names: {kind: Gadget}, versions: [{name: v1, served: true}]}'
