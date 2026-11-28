#!/usr/bin/env bash
# Lint + render the lore-platform umbrella Helm chart (every vendored
# subchart) and assert each subchart contributes resources. A cluster-free
# check for CI and local dev. Two renders:
#   1. defaults      — the chart as checked out; every subchart must emit
#                      resources (# Source: paths use chart NAMES, not dirs)
#   2. deploy flags  — the exact flags the old CI helm deploy
#                      passes on every deploy (keep the two in sync): the
#                      disabled lore-db ownership-reconciler must NOT render
# Regenerate/inspect locally with:
#
#   helm template lore-platform \
#     deploy/chart \
#     --namespace lore-floor --include-crds
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
chart="$repo/deploy/chart"

echo "[lore] helm lint (umbrella + subcharts)"
helm lint --with-subcharts "$chart"

echo "[lore] helm template (chart defaults)"
out="$(helm template lore-platform "$chart" --namespace lore-floor --include-crds)"

fail=0
require() {
	if grep -q -- "$1" <<<"$out"; then
		echo "  ok: $1"
	else
		echo "  MISSING: $1" >&2
		fail=1
	fi
}

# Every vendored subchart must contribute at least one rendered resource.
require "# Source: lore-platform/charts/lore-api/"
require "# Source: lore-platform/charts/lore-ui/"
require "# Source: lore-platform/charts/lore-db-helm/"
# The ui-helm pre-install/pre-upgrade migrations hook must survive, and it
# must always resolve inside helm's 5m deadline — a hook still InProgress at
# the deadline wedged every later umbrella deploy (#1650).
require "# Source: lore-platform/charts/lore-ui/templates/migrate-job.yaml"
require "activeDeadlineSeconds: 270"
require "backoffLimit: 0"

if [ "$fail" -ne 0 ]; then
	echo "lore-platform umbrella render check FAILED" >&2
	exit 1
fi

echo "[lore] helm template (deploy flags)"
deploy_out="$(helm template lore-platform "$chart" \
	--namespace lore-floor --include-crds \
	--set lore-db-helm.ownershipReconciler.enabled=false)"

if grep -q "lore-db-ownership-reconciler" <<<"$deploy_out"; then
	echo "  UNEXPECTED: ownership-reconciler rendered despite enabled=false" >&2
	fail=1
else
	echo "  ok: ownership-reconciler absent when disabled"
fi

if [ "$fail" -ne 0 ]; then
	echo "lore-platform umbrella render check FAILED" >&2
	exit 1
fi

source "$repo/scripts/ci/render-assertions.sh"

fixture="$repo/infra/chart-ci-values/umbrella-full.yaml"
install_values="$(mktemp)"
trap 'rm -rf "$install_values"' EXIT
yq '.["lore-platform"]' "$repo/deploy/install/values.yaml" >"$install_values"
lore_namespaces='^(lore-api|lore-ui|lore-stations|lore-dgraph|lore-db)$'
render() { helm template lore-platform "$chart" --namespace lore-floor --include-crds -f "$fixture" "$@"; }
render_installed() { render -f "$install_values" "$@"; }

echo "[lore] render assertions (cloud-neutral fixture)"
neutral="$(render)"
installed="$(render_installed)"

echo "scheduling"
scheduled="$(render --set global.nodeSelector.pool=management \
	--set 'global.tolerations[0].key=pool' --set 'global.tolerations[0].operator=Exists')"
every_workload "$scheduled" "global.nodeSelector and global.tolerations reach every workload" \
	'.pod.nodeSelector.pool == "management" and (.pod.tolerations | length > 0)' "$lore_namespaces"
every_workload "$(render --set global.nodeSelector.pool=management --set lore-api.nodeSelector.pool=own)" \
	"a subchart's own nodeSelector wins over the global one" \
	'.pod.nodeSelector.pool == (if (.name | startswith("lore-api")) then "own" else "management" end)' '^lore-api$|^lore-ui$'
every_workload "$neutral" "no scheduling rule appears unless one is set" \
	'(.pod | has("nodeSelector") or has("tolerations")) | not' "$lore_namespaces"

echo "service accounts and storage"
every_workload "$neutral" "every workload has a dedicated ServiceAccount, and only the reconciler and the upgrade cleanup mount their token" \
	'(.pod.serviceAccountName // "default") != "default" and (.pod.automountServiceAccountToken == false or .name == "lore-db-ownership-reconciler" or .name == "lore-api-upgrade-cleanup")' "$lore_namespaces"
service_accounts_exist "$neutral" "$lore_namespaces"
rendered_lacks "$neutral" "no cloud identity annotation on a ServiceAccount unless a value sets one" \
	'.kind == "ServiceAccount" and ((.metadata.annotations // {}) | keys | any(test("^(iam\\.gke\\.io|azure\\.workload\\.identity|eks\\.amazonaws\\.com)")))'
rendered_text_lacks "$neutral" "no Google service account anywhere in the neutral render" 'gserviceaccount'

echo "identity: labels and annotations, nothing cloud-specific"
labelled="$(render --set global.podLabels.identity=on --set global.podAnnotations.identity=on \
	--set lore-db-helm.ownershipReconciler.enabled=true)"
every_workload "$labelled" "global.podLabels and global.podAnnotations reach every pod template (Deployments, StatefulSet, Jobs, courier CronJobs)" \
	'.meta.labels.identity == "on" and .meta.annotations.identity == "on"' "$lore_namespaces"
every_workload "$(render --set global.podLabels.identity=on --set lore-api.podLabels.identity=own)" \
	"a subchart's own podLabels win over the global ones" \
	'.meta.labels.identity == (if (.name | startswith("lore-api")) then "own" else "on" end)' '^lore-(api|ui)$'
for target in lore-api lore-ui lore-stations lore-mcp-gateway; do
	account="$target"
	own="$(render --set "${target}.podLabels.who=${target}" --set "${target}.podAnnotations.who=${target}" \
		--set "${target}.serviceAccount.annotations.who=${target}")"
	every_workload "$own" "${target}.podLabels and podAnnotations reach its Deployment and no other" \
		'.kind != "Deployment" or ((.name == "'"$target"'") == (.meta.labels.who == "'"$target"'" and .meta.annotations.who == "'"$target"'"))' "$lore_namespaces"
	rendered_has "$own" "${target}.serviceAccount.annotations reach its ServiceAccount" \
		'.kind == "ServiceAccount" and .metadata.name == "'"$account"'" and .metadata.annotations.who == "'"$target"'"'
done
dgraph="$(render --set platform.dgraph.podLabels.who=dg --set platform.dgraph.podAnnotations.who=dg --set platform.dgraph.serviceAccount.annotations.who=dg)"
every_workload "$dgraph" "platform.dgraph.podLabels and podAnnotations reach the Dgraph pod and its schema Job" \
	'.meta.labels.who == "dg" and .meta.annotations.who == "dg"' '^lore-dgraph$'
rendered_has "$dgraph" "platform.dgraph.serviceAccount.annotations reach the Dgraph ServiceAccount" \
	'.kind == "ServiceAccount" and .metadata.name == "lore-dgraph" and .metadata.annotations.who == "dg"'
rendered_has "$(render --set lore-stations.courier.serviceAccount.annotations.who=c)" "lore-stations.courier.serviceAccount.annotations reach the courier ServiceAccount" \
	'.kind == "ServiceAccount" and .metadata.name == "lore-stations-courier" and .metadata.annotations.who == "c"'
every_workload "$(render --set lore-stations.courier.podLabels.who=c --set lore-stations.courier.podAnnotations.who=c)" "lore-stations.courier.podLabels and podAnnotations reach the courier CronJobs" \
	'.kind != "CronJob" or (.meta.labels.who == "c" and .meta.annotations.who == "c")' '^lore-stations$'
rendered_has "$(render --set lore-ui.migrations.serviceAccount.annotations.who=m)" "lore-ui.migrations.serviceAccount.annotations reach the migrate ServiceAccount" \
	'.kind == "ServiceAccount" and .metadata.name == "lore-ui-migrate" and .metadata.annotations.who == "m"'
rendered_has "$(render --set lore-db-helm.ownershipReconciler.enabled=true --set lore-db-helm.ownershipReconciler.serviceAccount.annotations.who=r)" "ownershipReconciler.serviceAccount.annotations reach the reconciler ServiceAccount" \
	'.kind == "ServiceAccount" and .metadata.name == "lore-db-ownership-reconciler" and .metadata.annotations.who == "r"'
rendered_lacks "$neutral" "Dgraph keeps its own telemetry by default (our own cluster)" \
	'.kind == "StatefulSet" and ([.spec.template.spec.containers[0].env[]? | select(.name | test("TELEMETRY"))] | length > 0)'
rendered_has "$(render --set platform.dgraph.telemetry=false)" "platform.dgraph.telemetry=false switches off Dgraph's usage reports and Sentry (both processes)" \
	'.kind == "StatefulSet" and ([.spec.template.spec.containers[0].env[] | select(.name == "DGRAPH_ALPHA_TELEMETRY" or .name == "DGRAPH_ZERO_TELEMETRY") | .value] == ["reports=false; sentry=false;", "reports=false; sentry=false;"])'
rendered_lacks "$neutral" "Dgraph names no storage class unless asked" \
	'.kind == "StatefulSet" and (.spec.volumeClaimTemplates[0].spec | has("storageClassName"))'
rendered_has "$(render --set platform.dgraph.storageClass=fast)" "Dgraph uses platform.dgraph.storageClass when set" \
	'.kind == "StatefulSet" and .spec.volumeClaimTemplates[0].spec.storageClassName == "fast"'
rendered_lacks "$neutral" "the gcp-cost-sync courier is off without a Google project" \
	'.kind == "CronJob" and (.metadata.name | endswith("gcp-cost-sync"))'
stations_ingest_url='.kind == "Deployment" and .metadata.name == "lore-stations" and any(.spec.template.spec.containers[].env[]?; .name == "LORE_INGEST_URL")'
rendered_has "$(render --set lore-stations.ingestUrl=https://lore-api.example.com)" "lore-stations.ingestUrl reaches the stations Deployment as LORE_INGEST_URL" \
	"$stations_ingest_url"
rendered_lacks "$(render --set lore-stations.ingestUrl=)" "an empty lore-stations.ingestUrl renders no LORE_INGEST_URL" \
	"$stations_ingest_url"
for service in lore-api lore-stations; do
	release_env='.kind == "Deployment" and .metadata.name == "'"$service"'" and any(.spec.template.spec.containers[0].env[]?; .name == "LORE_RELEASE" and .value == "v1.2.3")'
	rendered_has "$(render --set "${service}.image.tag=v1.2.3")" "${service} on image tag v1.2.3 runs with LORE_RELEASE=v1.2.3" "$release_env"
	rendered_lacks "$(render --set "${service}.image.tag=3a1f536")" "${service} on a commit image tag runs with no LORE_RELEASE" \
		'.kind == "Deployment" and .metadata.name == "'"$service"'" and any(.spec.template.spec.containers[0].env[]?; .name == "LORE_RELEASE")'
done
rendered_has "$neutral" "the azure-cost-sync courier is rendered by default (our own cluster)" \
	'.kind == "CronJob" and (.metadata.name | endswith("azure-cost-sync"))'
rendered_lacks "$(render --set 'lore-stations.skipCourierJobs={azure-cost-sync}')" "skipCourierJobs leaves a courier job out" \
	'.kind == "CronJob" and (.metadata.name | endswith("azure-cost-sync"))'
rendered_has "$(render --set lore-stations.gcpProject=p)" "the gcp-cost-sync courier returns with a Google project" \
	'.kind == "CronJob" and (.metadata.name | endswith("gcp-cost-sync"))'

echo "ingress"
rendered_lacks "$neutral" "an ingress needs no cert-manager or external-dns annotation and no class" \
	'.kind == "Ingress" and (((.metadata.annotations // {}) | keys | any(startswith("cert-manager") or startswith("external-dns"))) or (.spec | has("ingressClassName")))'
rendered_has "$(render --set platform.clusterIssuer=issuer --set platform.ingressClassName=traefik --set platform.externalDns=true)" \
	"clusterIssuer, ingressClassName and externalDns are rendered when set" \
	'.kind == "Ingress" and .spec.ingressClassName == "traefik" and .metadata.annotations["cert-manager.io/cluster-issuer"] == "issuer" and (.metadata.annotations | has("external-dns.alpha.kubernetes.io/hostname"))'

echo "pod hardening (a value: off in the chart, on in deploy/install)"
every_workload "$neutral" "by default pods keep today's security context (our own cluster)" \
	'[.pod.containers[] | .securityContext.readOnlyRootFilesystem // false] | any | not' '^(lore-api|lore-ui)$'
every_workload "$installed" "pods run non-root under the RuntimeDefault seccomp profile" \
	'.pod.securityContext.runAsNonRoot == true and .pod.securityContext.seccompProfile.type == "RuntimeDefault"' "$lore_namespaces"
every_workload "$installed" "containers drop every capability, never escalate, and keep a read-only root" \
	'[(.pod.containers + (.pod.initContainers // []))[] | .securityContext.allowPrivilegeEscalation == false and .securityContext.capabilities.drop == ["ALL"]] | all' "$lore_namespaces"
every_workload "$installed" "the long-running workloads keep a read-only root filesystem" \
	'.kind == "Job" or .kind == "CronJob" or ([.pod.containers[] | .securityContext.readOnlyRootFilesystem == true] | all)' "$lore_namespaces"
every_workload "$installed" "no workload mounts a hostPath volume" \
	'[(.pod.volumes // [])[] | has("hostPath")] | any | not' "$lore_namespaces"
every_workload "$neutral" "images are pulled only when absent" \
	'[.pod.containers[] | .imagePullPolicy == "IfNotPresent"] | all' "$lore_namespaces"
every_workload "$neutral" "the Dgraph schema Job needs no package install at start" \
	'[.pod.containers[] | (.args // []) + (.command // []) | map(test("apk add")) | any] | any | not' '^lore-dgraph$'
digest="sha256:$(printf '0%.0s' {1..64})"
every_workload "$(render --set lore-api.image.digest=$digest --set lore-ui.image.digest=$digest \
	--set lore-stations.image.digest=$digest --set lore-mcp-gateway.image.digest=$digest)" \
	"image.digest pins the four application images" \
	'.kind != "Deployment" or (.pod.containers[0].image | endswith("@" + "'"$digest"'"))' '^(lore-api|lore-ui|lore-stations)$'
rendered_has "$neutral" "Dgraph keeps its PodDisruptionBudget by default" \
	'.kind == "PodDisruptionBudget" and .metadata.name == "lore-dgraph-alpha"'
rendered_has "$neutral" "lore-api keeps its PodDisruptionBudget by default" \
	'.kind == "PodDisruptionBudget" and .metadata.name == "lore-api"'
rendered_lacks "$installed" "the install renders no PodDisruptionBudget for a single replica" \
	'.kind == "PodDisruptionBudget"'

echo "network policies and pod security (opt in)"
rendered_lacks "$neutral" "no NetworkPolicy beyond the agent egress rule by default" \
	'.kind == "NetworkPolicy" and (.metadata.name | endswith("agent-egress") | not)'
rendered_lacks "$neutral" "no Pod Security label by default" \
	'.kind == "Namespace" and ((.metadata.labels // {}) | keys | any(startswith("pod-security")))'
policies="$(render --set platform.networkPolicies.enabled=true --set platform.podSecurity=restricted)"
for namespace in lore-api lore-ui lore-stations lore-dgraph; do
	rendered_has "$policies" "${namespace} is default-deny for ingress" \
		'.kind == "NetworkPolicy" and .metadata.name == "default-deny-ingress" and .metadata.namespace == "'"$namespace"'"'
done
rendered_has "$policies" "the ingress controller namespace reaches lore-api" \
	'.kind == "NetworkPolicy" and .metadata.namespace == "lore-api" and ((.spec.ingress // []) | map(.from[]?.namespaceSelector.matchLabels["kubernetes.io/metadata.name"]) | index("traefik") != null)'
dgraph_only_from_api='.kind == "NetworkPolicy" and .metadata.name == "allow-lore-dgraph" and .metadata.namespace == "lore-dgraph" and .spec.ingress == [{"from": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "lore-api"}}, "podSelector": {"matchLabels": {"app": "lore-api"}}}, {"podSelector": {}}], "ports": [{"protocol": "TCP", "port": 8080}, {"protocol": "TCP", "port": 9080}]}]'
rendered_has "$policies" "only the lore-api pods and Dgraph's own namespace reach Dgraph" "$dgraph_only_from_api"
rendered_count "$policies" "no other policy opens the Dgraph namespace" \
	'.kind == "NetworkPolicy" and .metadata.namespace == "lore-dgraph" and (.spec.ingress // [] | length > 0)' 1
callers_of() { echo '.kind == "NetworkPolicy" and .metadata.name == "allow-'"$1"'" and [.spec.ingress[0].from[] | .namespaceSelector.matchLabels["kubernetes.io/metadata.name"]] == '"$2"; }
rendered_has "$policies" "the ingress controller, the floor and the agent pods' namespace reach the MCP gateway" \
	"$(callers_of lore-mcp-gateway '["traefik", "lore-floor", "ai-agents"]')"
rendered_has "$(render --set platform.networkPolicies.enabled=true --set lore-mcp-gateway.agentPods.namespace=)" \
	"a blank agent pods' namespace adds no blank caller to the MCP gateway" "$(callers_of lore-mcp-gateway '["traefik", "lore-floor"]')"
rendered_has "$(render --set platform.networkPolicies.enabled=true --set lore-mcp-gateway.agentPods.namespace=lore-floor)" \
	"an agent pods' namespace equal to the floor's is listed once" "$(callers_of lore-mcp-gateway '["traefik", "lore-floor"]')"
rendered_has "$policies" "the ingress controller and lore-api reach the web UI" "$(callers_of lore-ui '["traefik", "lore-api"]')"
rendered_has "$policies" "the floor namespace reaches lore-api" \
	'.kind == "NetworkPolicy" and .metadata.namespace == "lore-api" and ([(.spec.ingress // [])[].from[]?.namespaceSelector.matchLabels["kubernetes.io/metadata.name"]] | index("lore-floor") != null)'
rendered_has "$policies" "the monitoring namespace reaches the metrics ports" \
	'.kind == "NetworkPolicy" and .metadata.namespace == "lore-api" and ([(.spec.ingress // [])[] | select(any(.from[]?.namespaceSelector.matchLabels["kubernetes.io/metadata.name"]; . == "monitoring")) | .ports[].port] | index(9464) != null)'
rendered_has "$policies" "the Dgraph namespace enforces the restricted Pod Security profile" \
	'.kind == "Namespace" and .metadata.name == "lore-dgraph" and .metadata.labels["pod-security.kubernetes.io/enforce"] == "restricted"'
every_workload "$(render_installed --set platform.podSecurity=restricted)" \
	"every workload in a restricted namespace satisfies the restricted profile" \
	'.pod.securityContext.runAsNonRoot == true and .pod.securityContext.seccompProfile.type == "RuntimeDefault" and ([(.pod.containers + (.pod.initContainers // []))[] | .securityContext.allowPrivilegeEscalation == false and .securityContext.capabilities.drop == ["ALL"]] | all)' \
	'^(lore-api|lore-ui|lore-stations|lore-dgraph)$'

echo "network policies on the internal cluster (deploy/clusters/internal-cluster.values.yaml)"
internal="$(helm template lore "$chart" --namespace lore -f "$repo/deploy/clusters/internal-cluster.values.yaml")"
for namespace in lore-api lore-ui lore-stations lore-dgraph; do
	rendered_has "$internal" "${namespace} is default-deny for ingress" \
		'.kind == "NetworkPolicy" and .metadata.name == "default-deny-ingress" and .metadata.namespace == "'"$namespace"'"'
done
rendered_has "$internal" "only the lore-api pods and Dgraph's own namespace reach Dgraph" "$dgraph_only_from_api"
while read -r namespace app caller port; do
	rendered_has "$internal" "${caller} reaches ${app} on ${port}" \
		'.kind == "NetworkPolicy" and .metadata.namespace == "'"$namespace"'" and .spec.podSelector.matchLabels.app == "'"$app"'" and any(.spec.ingress[]; any(.from[]; .namespaceSelector.matchLabels["kubernetes.io/metadata.name"] == "'"$caller"'") and any(.ports[]; .port == '"$port"'))'
done <<'CALLERS'
lore-api lore-api ingress-nginx 3000
lore-api lore-api lore-ui 3000
lore-api lore-api lore-stations 3000
lore-api lore-api floor 3000
lore-api lore-api monitoring 9464
lore-api lore-mcp-gateway ingress-nginx 8080
lore-api lore-mcp-gateway floor 8080
lore-api lore-mcp-gateway ai-agents 8080
lore-api lore-mcp-gateway monitoring 9464
lore-ui lore-ui ingress-nginx 3000
lore-ui lore-ui lore-api 3000
lore-stations lore-stations lore-api 8080
lore-stations lore-stations floor 8080
lore-stations lore-stations monitoring 9464
CALLERS
rendered_has "$internal" "exactly ingress-nginx, floor and ai-agents reach the MCP gateway" \
	"$(callers_of lore-mcp-gateway '["ingress-nginx", "floor", "ai-agents"]')"
rendered_has "$internal" "exactly ingress-nginx and lore-api reach the web UI" "$(callers_of lore-ui '["ingress-nginx", "lore-api"]')"
rendered_has "$internal" "the agent pods' egress rule to the gateway sits in ai-agents" \
	'.kind == "NetworkPolicy" and .metadata.name == "lore-mcp-gateway-agent-egress" and .metadata.namespace == "ai-agents"'
rendered_lacks "$internal" "no policy names an ingress controller namespace the internal cluster does not run" \
	'.kind == "NetworkPolicy" and ([.spec.ingress[]?.from[]?.namespaceSelector.matchLabels["kubernetes.io/metadata.name"]] | index("traefik") != null)'

echo "gateway token"
rendered_lacks "$neutral" "the gateway holds no static inbound bearer (FR-046)" '.kind == "Deployment" and .metadata.name == "lore-mcp-gateway" and ([.. | objects | select(.name? == "LORE_MCP_AUTH_TOKEN")] | length) > 0'
split="$(render --set lore-mcp-gateway.ingestTokenSecret.name=lore-ingest-token)"

echo "shared admin token: withdrawn by the values, kept where the values name it (FR-121, FR-122)"
# stations' LORE_INGEST_TOKEN is the Floor<->stations token (lore-agent-internal-token), which lore-api rejects: the shared admin token is the Secret lore-ingest-token.
reads_shared_token='([.. | objects | select(.secretKeyRef?.name == "lore-ingest-token")] | length) > 0'
is_workload='(.kind == "Deployment" or .kind == "StatefulSet" or .kind == "CronJob" or .kind == "Job")'
for rendered_name in neutral installed; do
	rendered_lacks "${!rendered_name}" "no workload of the ${rendered_name} render reads the lore-ingest-token Secret" "$is_workload and $reads_shared_token"
	rendered_lacks "${!rendered_name}" "no workload of the ${rendered_name} render but lore-stations has an env named LORE_INGEST_TOKEN" \
		"$is_workload"' and .metadata.name != "lore-stations" and ([.. | objects | select(.name? == "LORE_INGEST_TOKEN")] | length) > 0'
	rendered_has "${!rendered_name}" "the stations of the ${rendered_name} render read the Floor's token under that name, not the shared one" \
		'.kind == "Deployment" and .metadata.name == "lore-stations" and ([.spec.template.spec.containers[0].env[] | select(.name == "LORE_INGEST_TOKEN") | .valueFrom.secretKeyRef.name] == ["lore-agent-internal-token"])'
done
for holder in lore-api lore-mcp-gateway; do
	rendered_has "$internal" "the internal cluster's ${holder} still holds LORE_INGEST_TOKEN from lore-ingest-token" \
		'.kind == "Deployment" and .metadata.name == "'"$holder"'" and ([.spec.template.spec.containers[0].env[] | select(.name == "LORE_INGEST_TOKEN") | .valueFrom.secretKeyRef.name] == ["lore-ingest-token"])'
done
rendered_has "$internal" "the internal cluster's stations present a token of their own to lore-api" \
	'.kind == "Deployment" and .metadata.name == "lore-stations" and ([.spec.template.spec.containers[0].env[] | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name] == ["lore-station-token"])'
rendered_has "$internal" "the internal cluster's lore-api recognises the stations token from a Secret of its own" \
	'.kind == "Deployment" and .metadata.name == "lore-api" and ([.spec.template.spec.containers[0].env[] | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name] == ["lore-api-station-token"])'
rendered_has "$internal" "the internal cluster renders courier CronJobs" '.kind == "CronJob" and (.metadata.name | test("^lore-stations-courier-"))'
rendered_lacks "$internal" "every courier CronJob of the internal cluster presents the stations' own token" \
	'.kind == "CronJob" and (.metadata.name | test("^lore-stations-courier-")) and ([.spec.jobTemplate.spec.template.spec.containers[0].env[]? | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name] != ["lore-station-token"])'
rendered_has "$installed" "the install gives the gateway FLOOR_API_URL and no gateway signing key on the gateway or lore-api" \
	'.kind == "Deployment" and (.metadata.name == "lore-mcp-gateway" or .metadata.name == "lore-api") and ([.spec.template.spec.containers[0].env[] | select(.name | test("SIGNING_KEY|RETIRED_KEYS"))] | length) == 0'
rendered_has "$installed" "lore-mcp-gateway reads the floor's key set at FLOOR_API_URL" \
	'.kind == "Deployment" and .metadata.name == "lore-mcp-gateway" and ([.spec.template.spec.containers[0].env[] | select(.name == "FLOOR_API_URL") | .value] == ["http://lore-floor-api.lore-floor.svc.cluster.local:8080"])'

echo "step 3 oauth rollback"
rendered_has "$installed" "the install values wire GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET from lore-github-oauth next to the Step 3 App settings (FR-147)" \
	'.kind == "Deployment" and .metadata.name == "lore-api" and ([.spec.template.spec.containers[0].env[] | select(.name == "GITHUB_APP_CLIENT_ID" or .name == "GITHUB_APP_CLIENT_SECRET") | .valueFrom.secretKeyRef.name] == ["github-app-credentials", "github-app-credentials"]) and ([.spec.template.spec.containers[0].env[] | select(.name == "GITHUB_OAUTH_CLIENT_ID" or .name == "GITHUB_OAUTH_CLIENT_SECRET") | .valueFrom.secretKeyRef.name] == ["lore-github-oauth", "lore-github-oauth"])'

echo "stations token (FR-348, FR-349, FR-101)"
rendered_has "$installed" "the install renders courier CronJobs" \
	'.kind == "CronJob" and (.metadata.name | test("^lore-stations-courier-"))'
rendered_lacks "$installed" "every courier CronJob reads LORE_STATION_TOKEN instead of LORE_INGEST_TOKEN (FR-348)" \
	'.kind == "CronJob" and (.metadata.name | test("^lore-stations-courier-")) and (([.spec.jobTemplate.spec.template.spec.containers[0].env[]? | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name] | length) != 1 or ([.spec.jobTemplate.spec.template.spec.containers[0].env[]? | select(.name == "LORE_INGEST_TOKEN")] | length) > 0 or (((.spec.jobTemplate.spec.template.spec.containers[0].command // .spec.jobTemplate.spec.template.spec.containers[0].args // []) | join("\n")) | (contains("LORE_STATION_TOKEN") | not) or contains("LORE_INGEST_TOKEN")))'
station_token_secret="$(render_workloads "$installed" | jq -r 'select(.kind == "Deployment" and .name == "lore-stations") | .pod.containers[0].env[]? | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name // empty' | head -n1)"
if [[ -z "$station_token_secret" ]]; then
	render_fail "lore-stations Deployment reads no Secret for LORE_STATION_TOKEN"
else
	render_ok "lore-stations Deployment reads LORE_STATION_TOKEN from ${station_token_secret}"
	rendered_lacks "$installed" "every courier CronJob reads the same stations token Secret (${station_token_secret}) (FR-348, FR-349)" \
		'.kind == "CronJob" and (.metadata.name | test("^lore-stations-courier-")) and ([.spec.jobTemplate.spec.template.spec.containers[0].env[]? | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name] != ["'"$station_token_secret"'"])'
	every_workload "$installed" "only lore-stations and lore-stations-courier-* read the stations token Secret (${station_token_secret}) (FR-349)" \
		'((.kind == "Deployment" and .name == "lore-stations") or (.kind == "CronJob" and (.name | test("^lore-stations-courier-")))) or (([((.pod.containers + (.pod.initContainers // []))[] | (.env[]?.valueFrom.secretKeyRef.name?, .envFrom[]?.secretRef.name?)), .pod.volumes[]?.secret.secretName?] | index("'"$station_token_secret"'")) == null)'
fi
rotated_stations="$(render_installed --set lore-stations.stationTokenSecret.name=lore-station-token-rotated)"
rendered_has "$rotated_stations" "rotating stationTokenSecret updates lore-stations LORE_STATION_TOKEN without changing its other env secrets (FR-101)" \
	'.kind == "Deployment" and .metadata.name == "lore-stations" and ([.spec.template.spec.containers[0].env[] | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name] == ["lore-station-token-rotated"]) and ([.spec.template.spec.containers[0].env[] | select(.name != "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name?] | index("lore-station-token-rotated") == null)'
rendered_lacks "$rotated_stations" "rotating stationTokenSecret moves every courier CronJob to the new Secret (FR-101)" \
	'.kind == "CronJob" and (.metadata.name | test("^lore-stations-courier-")) and ([.spec.jobTemplate.spec.template.spec.containers[0].env[]? | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name] != ["lore-station-token-rotated"])'
every_workload "$rotated_stations" "rotating stationTokenSecret touches no other workload Secret (FR-101)" \
	'((.kind == "Deployment" and .name == "lore-stations") or (.kind == "CronJob" and (.name | test("^lore-stations-courier-")))) or (([((.pod.containers + (.pod.initContainers // []))[] | (.env[]?.valueFrom.secretKeyRef.name?, .envFrom[]?.secretRef.name?)), .pod.volumes[]?.secret.secretName?] | index("lore-station-token-rotated")) == null)'

echo "the installed stations reach lore-api (FR-507, FR-508)"
lore_api_service="$(render_objects "$installed" | jq -r 'select(.kind == "Service" and .metadata.namespace == "lore-api" and .metadata.name == "lore-api") | "http://\(.metadata.name).\(.metadata.namespace).svc.cluster.local:\(.spec.ports[] | select(.name == "http") | .port)"')"
stations_api_url="$(render_workloads "$installed" | jq -r 'select(.kind == "Deployment" and .name == "lore-stations") | .pod.containers[0].env[] | select(.name == "LORE_API_URL") | .value')"
if [[ -n "$lore_api_service" && "$stations_api_url" == "$lore_api_service" ]]; then
	render_ok "the installed stations call lore-api at its in-cluster Service (${lore_api_service}) (FR-507)"
else
	render_fail "the installed stations' LORE_API_URL is '${stations_api_url}', not lore-api's in-cluster Service '${lore_api_service}' (FR-507)"
fi
lore_api_station_secret="$(render_workloads "$installed" | jq -r 'select(.kind == "Deployment" and .name == "lore-api") | .pod.containers[0].env[] | select(.name == "LORE_STATION_TOKEN") | .valueFrom.secretKeyRef.name // empty')"
if [[ -n "$lore_api_station_secret" && "$lore_api_station_secret" != "$station_token_secret" ]]; then
	render_ok "the installed lore-api knows the stations token from a Secret of its own (${lore_api_station_secret}) (FR-508)"
else
	render_fail "the installed lore-api reads LORE_STATION_TOKEN from '${lore_api_station_secret}': it needs a Secret of its own to recognise the stations token (FR-508)"
fi
rendered_lacks "$neutral" "lore-api reads no LORE_STATION_TOKEN unless stationTokenSecret names a Secret" \
	'.kind == "Deployment" and .metadata.name == "lore-api" and any(.spec.template.spec.containers[0].env[]; .name == "LORE_STATION_TOKEN")'
install_chart="$(mktemp -d)"
trap 'rm -rf "$install_values" "$install_chart"' EXIT
cp -R "$repo/deploy/install/templates" "$repo/deploy/install/values.yaml" "$install_chart/"
printf 'apiVersion: v2\nname: lore-install\nversion: 0.1.0\n' >"$install_chart/Chart.yaml"
install_secrets="$(helm template lore "$install_chart" --namespace lore-floor --set secrets.stationToken=the-stations-token-of-32-characters \
	--set secrets.githubApp.appId=1 --set secrets.githubApp.privateKey=key --set secrets.githubApp.installationId=2)"
rendered_count "$install_secrets" "the install writes the one stations token to the stations and to lore-api's own Secret (FR-508)" \
	'.kind == "Secret" and .stringData.token == "the-stations-token-of-32-characters" and ((.metadata.namespace == "lore-stations" and .metadata.name == "'"$station_token_secret"'") or (.metadata.namespace == "lore-api" and .metadata.name == "'"$lore_api_station_secret"'"))' 2

echo "the install's own Secrets (deploy/install/templates)"
render_install_secrets() {
	helm template lore "$install_chart" --namespace lore-floor \
		--set secrets.githubApp.appId=1 --set secrets.githubApp.privateKey=key --set secrets.githubApp.installationId=2 \
		--set secrets.githubApp.clientId=client --set secrets.githubApp.clientSecret=client-secret "$@"
}
app_webhook_key="$(render_workloads "$installed" | jq -r 'select(.kind == "Deployment" and .name == "lore-api") | .pod.containers[0].env[] | select(.name == "GITHUB_APP_WEBHOOK_SECRET") | .valueFrom.secretKeyRef | "\(.name)/\(.key)"')"
if [[ "$app_webhook_key" == "github-app-credentials/webhook-secret" ]]; then
	render_ok "the installed lore-api reads GITHUB_APP_WEBHOOK_SECRET from github-app-credentials/webhook-secret"
else
	render_fail "the installed lore-api reads GITHUB_APP_WEBHOOK_SECRET from '${app_webhook_key}', not github-app-credentials/webhook-secret"
fi
install_secrets="$(render_install_secrets --set secrets.webhookSecret=repository-webhooks-secret-of-32-chars)"
rendered_has "$install_secrets" "the install generates the App webhook secret lore-api needs to start, apart from the repository webhooks' secret (FR-504)" \
	'.kind == "Secret" and .metadata.namespace == "lore-api" and .metadata.name == "github-app-credentials" and (.stringData["webhook-secret"] | length >= 32) and .stringData["webhook-secret"] != "repository-webhooks-secret-of-32-chars"'
rendered_has "$(render_install_secrets --set secrets.githubApp.webhookSecret=the-app-webhook-secret-of-32-chars)" "secrets.githubApp.webhookSecret sets the App webhook secret (FR-504)" \
	'.kind == "Secret" and .metadata.namespace == "lore-api" and .metadata.name == "github-app-credentials" and .stringData["webhook-secret"] == "the-app-webhook-secret-of-32-chars"'
if short_secret_render="$(render_install_secrets --set secrets.githubApp.webhookSecret=too-short 2>&1)"; then
	render_fail "an App webhook secret shorter than 32 characters renders instead of stopping the install (FR-509)"
elif grep -q "secrets.githubApp.webhookSecret is 9 characters; it must be at least 32" <<<"$short_secret_render"; then
	render_ok "an App webhook secret shorter than 32 characters stops the install, naming the setting (FR-509)"
else
	render_fail "a too-short App webhook secret stops the install without naming secrets.githubApp.webhookSecret (FR-509)"
fi
rendered_lacks "$install_secrets" "the stations' copy of the App carries no webhook secret" \
	'.kind == "Secret" and .metadata.name == "lore-stations-github-app" and (.stringData | has("webhook-secret"))'

echo "the gateway's own token (FR-529)"
for holder in lore-api lore-mcp-gateway; do
	rendered_lacks "$neutral" "${holder} reads no LORE_GATEWAY_TOKEN unless gatewayTokenSecret names a Secret (FR-529)" \
		'.kind == "Deployment" and .metadata.name == "'"$holder"'" and any(.spec.template.spec.containers[0].env[]; .name == "LORE_GATEWAY_TOKEN")'
	rendered_has "$installed" "the installed ${holder} reads LORE_GATEWAY_TOKEN from lore-gateway-token (FR-529)" \
		'.kind == "Deployment" and .metadata.namespace == "lore-api" and .metadata.name == "'"$holder"'" and ([.spec.template.spec.containers[0].env[] | select(.name == "LORE_GATEWAY_TOKEN") | .valueFrom.secretKeyRef | "\(.name)/\(.key)"] == ["lore-gateway-token/token"])'
	rendered_has "$internal" "the internal cluster's ${holder} reads LORE_GATEWAY_TOKEN from lore-gateway-token" \
		'.kind == "Deployment" and .metadata.name == "'"$holder"'" and ([.spec.template.spec.containers[0].env[] | select(.name == "LORE_GATEWAY_TOKEN") | .valueFrom.secretKeyRef | "\(.name)/\(.key)"] == ["lore-gateway-token/token"])'
done
for rendered_name in installed internal; do
	every_workload "${!rendered_name}" "only lore-api and lore-mcp-gateway read the gateway's own token Secret in the ${rendered_name} render (FR-529)" \
		'(.kind == "Deployment" and (.name == "lore-api" or .name == "lore-mcp-gateway")) or (([((.pod.containers + (.pod.initContainers // []))[] | (.env[]?.valueFrom.secretKeyRef.name?, .envFrom[]?.secretRef.name?)), .pod.volumes[]?.secret.secretName?] | index("lore-gateway-token")) == null)'
done
rendered_count "$internal" "the internal cluster fills lore-gateway-token in lore-api from the Secret Manager key of the same name, once" \
	'.kind == "ExternalSecret" and .metadata.namespace == "lore-api" and .spec.target.name == "lore-gateway-token" and ([.spec.data[] | "\(.secretKey)=\(.remoteRef.key)"] == ["token=lore-gateway-token"])' 1
rendered_count "$(render_install_secrets --set secrets.gatewayToken=the-gateway-own-token-of-32-chars)" "the install writes the gateway's own token to one Secret, in lore-api (FR-529)" \
	'.kind == "Secret" and .stringData.token == "the-gateway-own-token-of-32-chars"' 1
rendered_has "$(render_install_secrets)" "the install generates the gateway's own token when none is set (FR-529)" \
	'.kind == "Secret" and .metadata.namespace == "lore-api" and .metadata.name == "lore-gateway-token" and (.stringData.token | length >= 32)'

echo "Lore's own model (T09)"
for service in lore-api lore-stations; do
	no_model_error="$(render --set "${service}.env.LORE_LLM_PROVIDER=openai" 2>&1 >/dev/null || true)"
	grep -q "${service}: env.LORE_FACT_MODEL is required when env.LORE_LLM_PROVIDER is openai" <<<"$no_model_error" &&
		render_ok "${service} with the openai provider and no LORE_FACT_MODEL is refused" ||
		render_fail "${service} with the openai provider and no LORE_FACT_MODEL rendered"
done

echo "the five copies of the shared helpers stay identical"
helpers="$(sha256sum "$chart"/charts/*/templates/_lore.tpl | cut -d' ' -f1 | sort -u | wc -l)"
if [[ "$helpers" == 1 ]]; then render_ok "every subchart's _lore.tpl is the same file"; else render_fail "the subcharts' _lore.tpl files differ"; fi

finish_assertions "lore-platform umbrella render assertions"
echo "lore-platform umbrella renders with every subchart."
