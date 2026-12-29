#!/usr/bin/env bash
set -euo pipefail

readonly kubernetes_version="${KUBERNETES_VERSION:-1.36.0}"
# Shared by chart and schema downloads. Fast Gate's job limit is 10 minutes.
readonly download_budget="${DOWNLOAD_BUDGET:-300}"
# Seconds to wait before each schema retry. How long GitHub refuses schema
# downloads for is unknown, so these are a choice: a short wait first, then past
# the minute that GitHub's REST API docs ask for after a rate limit.
readonly schema_waits=(15 30 60)
readonly repository_root="$(git rev-parse --show-toplevel)"
readonly validation_tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/mothership-gitops-validate.XXXXXX")"

cleanup() {
  rm -rf -- "${validation_tmp_dir}"
}
trap cleanup EXIT

export HELM_CACHE_HOME="${validation_tmp_dir}/helm/cache"
export HELM_CONFIG_HOME="${validation_tmp_dir}/helm/config"
export HELM_DATA_HOME="${validation_tmp_dir}/helm/data"

readonly rendered_dir="${validation_tmp_dir}/rendered"
readonly crd_schema_dir="${validation_tmp_dir}/crd-schemas"

mkdir -p "${validation_tmp_dir}/schema-cache" "${rendered_dir}" "${crd_schema_dir}"

cd "${repository_root}"

# Download a chart archive, retrying because registries and GitHub release
# downloads time out intermittently. An error ending in "not found" is
# permanent and fails at once; Helm has no exit code for it, so this matches the
# text, and an unrecognised error is retried. Helm has no overall timeout
# either, so no download runs past download_budget seconds into the script.
# Rendering is not retried.
pull_chart() {
  local destination="$1" log="$1/pull.log" attempt remaining
  shift
  for attempt in 1 2 3; do
    remaining=$((download_budget - SECONDS))
    # timeout reads 0 as no limit.
    if [[ "${remaining}" -lt 1 ]]; then
      remaining=1
    fi
    if timeout -k 5 "${remaining}" helm pull "$@" --destination "${destination}" 2> "${log}"; then
      cat "${log}" >&2
      return 0
    fi
    cat "${log}" >&2
    echo "chart download failed (attempt ${attempt} of 3)" >&2
    if grep -Eiq 'not found( in .* repository)?$' "${log}"; then
      echo "chart or repository does not exist; not retrying" >&2
      return 1
    fi
    if [[ "${SECONDS}" -ge "${download_budget}" ]]; then
      echo "chart downloads stopped: ${download_budget} s download budget used up" >&2
      return 1
    fi
    if [[ "${attempt}" -lt 3 ]]; then
      sleep $((attempt * 5))
    fi
  done
  return 1
}

# Write a JSON schema for every CustomResourceDefinition version that the
# rendered charts serve, so custom resources are checked against the versions
# this repository deploys (#223). A CRD's schema accepts fields it doesn't list
# and says nothing about metadata, but the API server drops or refuses unknown
# fields in both, so these schemas refuse them. Only a map whose "type" is
# "object" is an object's schema; testing just for "properties" or "required"
# would also match a CRD field with that name. A version without a schema gets no
# file, so kubeconform fails its resources.
build_crd_schemas() {
  # shellcheck disable=SC2016 # yq reads these variables, not the shell
  (cd "${crd_schema_dir}" && yq -o=json -I=0 --split-exp '.["$id"]' '
    select(.kind == "CustomResourceDefinition") | .spec as $spec
    | .spec.versions[] | select(.served and .schema.openAPIV3Schema) | .name as $version
    | .schema.openAPIV3Schema
    | (.. | select(tag == "!!map" and .type == "object" and .additionalProperties == null
        and .["x-kubernetes-preserve-unknown-fields"] != true
      ) | .additionalProperties) = false
    # The API server fills in defaults before it checks required fields. An
    # empty "required" list is not valid in a schema.
    | del(.. | select(tag == "!!map" and .type == "object") | . as $object
        | .required[] | select(. as $field | $object.properties[$field].default != null))
    | del(.. | select(tag == "!!map" and .type == "object" and (.required | length) == 0) | .required)
    | (.. | select(tag == "!!map" and .nullable == true and has("type")) | .type) |= [., "null"]
    # kubeconform ignores case when it looks up the schema for a kind.
    | .properties.kind = {"enum": [$spec.names.kind]}
    # Other metadata fields are refused. The server or a controller sets most of
    # them, such as uid, and an apply needs name instead of generateName.
    | .required = ((.required // []) + ["metadata"] | unique)
    | .properties.metadata = {
        "type": "object",
        "additionalProperties": false,
        "required": ["name"],
        "properties": {
          "name": {"type": "string", "minLength": 1},
          "namespace": {"type": "string"},
          "creationTimestamp": {},
          "labels": {"type": "object", "additionalProperties": {"type": "string"}},
          "annotations": {"type": "object", "additionalProperties": {"type": "string"}},
          "finalizers": {"type": "array", "items": {"type": "string"}}
        }
      }
    | .["$id"] = $spec.group + "_" + ($spec.names.kind | downcase) + "_" + $version
  ' "${rendered_dir}"/*.yaml)
}

# Validate every rendered chart and every manifest in apps/, retrying because
# GitHub sometimes refuses schema downloads for a while (#218). kubeconform
# retries too, but within seconds. Schemas already downloaded stay in the cache,
# so a retry asks only for the missing ones. Any other failure, such as an
# invalid manifest, fails at once.
# kubeconform has no exit code for a failed download, so this matches its text.
# CustomResourceDefinitions are the only kind skipped; they have no published
# schema. Any other resource without a schema is an error.
validate_schemas() {
  local download_error='(failed|error while) downloading schema at |failed parsing schema from '
  local log="${validation_tmp_dir}/kubeconform.log" attempt=1 delay others
  while true; do
    if kubeconform \
      -cache "${validation_tmp_dir}/schema-cache" \
      -kubernetes-version "${kubernetes_version}" \
      -schema-location "${crd_schema_dir}/{{.Group}}_{{.ResourceKind}}_{{.ResourceAPIVersion}}.json" \
      -schema-location default \
      -skip apiextensions.k8s.io/v1/CustomResourceDefinition \
      -strict \
      -summary \
      "$@" 2>&1 | tee "${log}"; then
      return 0
    fi
    others="$(grep -Ev "^Summary: |${download_error}" "${log}" || true)"
    if [[ -n "${others}" ]] || ! grep -Eq "${download_error}" "${log}"; then
      return 1
    fi
    echo "schema download failed (attempt ${attempt} of $((${#schema_waits[@]} + 1)))" >&2
    if [[ "${attempt}" -gt "${#schema_waits[@]}" ]]; then
      return 1
    fi
    delay="${schema_waits[attempt - 1]}"
    if [[ $((SECONDS + delay)) -ge "${download_budget}" ]]; then
      echo "schema downloads stopped: a ${delay} s wait would pass the ${download_budget} s download budget" >&2
      return 1
    fi
    echo "retrying in ${delay} s" >&2
    sleep "${delay}"
    attempt=$((attempt + 1))
  done
}

yaml_files=()
while IFS= read -r yaml_file; do
  yaml_files+=("${yaml_file}")
done < <(rg --files --hidden --no-ignore --follow apps -g '*.{yaml,yml,json,jsonnet}' | sort)

if [[ ${#yaml_files[@]} -eq 0 ]]; then
  echo "No application manifests found under apps/" >&2
  exit 1
fi

# ArgoCD evaluates .jsonnet files. Nothing here can, and kubeconform skips them.
for yaml_file in "${yaml_files[@]}"; do
  if [[ "${yaml_file}" == *.jsonnet ]]; then
    echo "${yaml_file}: the gate can't check .jsonnet files; write the resource as YAML or JSON" >&2
    exit 1
  fi
done

# The loop below renders each Application whose spec.source has a chart, from
# its inline values alone. One with a path and a Git URL (http, ssh or
# user@host:) is trusted: a chart at that path is not rendered. Refuse every
# other shape before any download, because the loop would pass over its chart,
# values or version without a word (#227). Any other URL with a path may be a
# chart in an OCI registry. Not eval-all, which mixes up the names of several.
unrendered="$(
  yq eval -p=yaml -o=yaml -r '
    explode(.)
    | select(.kind == "Application" or .kind == "ApplicationSet" or .kind == "List")
    | select((
        .kind == "Application" and .spec.sources == null and .spec.sourceHydrator == null
        and (.spec.source | tag) == "!!map" and .spec.source.plugin == null
        and (
          ((.spec.source.chart // "") != "" and (.spec.source.path // "") == ""
            and .spec.source.kustomize == null and .spec.source.directory == null
            and (.spec.source.helm.valueFiles // [] | length) == 0
            and (.spec.source.helm.parameters // [] | length) == 0
            and (.spec.source.helm.fileParameters // [] | length) == 0)
          or ((.spec.source.chart // "") == "" and (.spec.source.path // "") != ""
            and .spec.source.helm == null
            and ([.spec.source.repoURL | select(tag == "!!str")
              | select(test("^(https?://|ssh://|[^/:@]+@[^/:@]+:)"))] | length) == 1)
        )
      ) | not)
    | filename + ": " + .kind + " " + (.metadata.name // ([.items[].metadata.name] | join(", ")))
  ' "${yaml_files[@]}"
)"
if [[ -n "${unrendered}" ]]; then
  printf '%s\n' "${unrendered}" >&2
  echo "The gate can't render the resources above, so a chart in them would go unchecked." \
    "Write each resource as its own document. Give an Application one spec.source: a chart" \
    "with inline Helm values only, or a path in a Git repository with no helm or plugin." \
    "docs/architecture.md lists what is refused." >&2
  exit 1
fi

rendered_count=0
unpinned_count=0

while IFS= read -r application_json; do
  source_file="$(printf '%s\n' "${application_json}" | yq -p=json -r '.file')"
  app_name="$(printf '%s\n' "${application_json}" | yq -p=json -r '.application.metadata.name')"
  release_name="$(printf '%s\n' "${application_json}" | yq -p=json -r '.application.spec.source.helm.releaseName // .application.metadata.name')"
  repo_url="$(printf '%s\n' "${application_json}" | yq -p=json -r '.application.spec.source.repoURL')"
  chart="$(printf '%s\n' "${application_json}" | yq -p=json -r '.application.spec.source.chart')"
  revision="$(printf '%s\n' "${application_json}" | yq -p=json -r '.application.spec.source.targetRevision')"
  namespace="$(printf '%s\n' "${application_json}" | yq -p=json -r '.application.spec.destination.namespace')"

  if [[ ! "${revision}" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$ ]]; then
    printf '%s: %s chart=%s revision=%s is not exact-pinned; pin it to the live version\n' \
      "${source_file}" "${app_name}" "${chart}" "${revision}" >&2
    unpinned_count=$((unpinned_count + 1))
    continue
  fi

  values_object_file="${validation_tmp_dir}/${app_name}-values-object.yaml"
  inline_values_file="${validation_tmp_dir}/${app_name}-inline-values.yaml"
  # Numbered, because two Applications can share a name.
  rendered_file="${rendered_dir}/${rendered_count}-${app_name}.yaml"

  printf '%s\n' "${application_json}" \
    | yq -p=json -o=yaml '.application.spec.source.helm.valuesObject // {}' \
    > "${values_object_file}"

  inline_values="$(printf '%s\n' "${application_json}" | yq -p=json -r '.application.spec.source.helm.values // ""')"
  helm_args=(
    --namespace "${namespace}"
    --kube-version "${kubernetes_version}"
    --include-crds
    --skip-tests
    --values "${values_object_file}"
  )

  if [[ -n "${inline_values}" ]]; then
    printf '%s\n' "${inline_values}" > "${inline_values_file}"
    helm_args+=(--values "${inline_values_file}")
  fi

  if [[ "${repo_url}" == http://* || "${repo_url}" == https://* ]]; then
    chart_ref=(--repo "${repo_url}" "${chart}")
  else
    chart_ref=("oci://${repo_url#oci://}/${chart}")
  fi

  printf 'render %-26s chart=%s revision=%s\n' \
    "${app_name}" "${chart}" "${revision}"
  chart_dir="$(mktemp -d "${validation_tmp_dir}/chart.XXXXXX")"
  pull_chart "${chart_dir}" "${chart_ref[@]}" --version "${revision#v}"
  helm template "${release_name}" "${chart_dir}"/*.tgz "${helm_args[@]}" > "${rendered_file}"

  # The Major Review workflow sets RENDER_DIR to diff renders across revisions.
  if [[ -n "${RENDER_DIR:-}" ]]; then
    mkdir -p "${RENDER_DIR}"
    cp "${rendered_file}" "${RENDER_DIR}/${app_name}.yaml"
  fi

  rendered_count=$((rendered_count + 1))
done < <(
  yq eval-all -p=yaml -o=json -I=0 \
    'select(.kind == "Application" and (.spec.source.chart // "") != "") | {"file": filename, "application": .}' \
    "${yaml_files[@]}"
)

if [[ "${unpinned_count}" -ne 0 ]]; then
  echo "${unpinned_count} chart Application(s) use a floating targetRevision" >&2
  exit 1
fi

if [[ "${rendered_count}" -eq 0 ]]; then
  echo "No exact-pinned chart Applications were rendered" >&2
  exit 1
fi

build_crd_schemas
validate_schemas "${rendered_dir}" "${yaml_files[@]}"

printf 'Validated %d exact-pinned chart Application(s) and %d file(s) in apps/.\n' \
  "${rendered_count}" "${#yaml_files[@]}"
