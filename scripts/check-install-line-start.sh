#!/usr/bin/env bash
# Renders the line-start settings of the lore-install chart (an outside station
# service starting an assembly line through lore-api) and asserts on the output:
# off by default, the two Secrets of one token, the checks that stop a render
# (with secrets.create true and false), the rotation rule for the client's copy,
# and the env lore-api gets. Needs helm and yq only.
#
# lore-install's own dependencies (the floor chart from the registry, Utopia from
# a sibling checkout) are not needed: the install chart's templates are copied
# beside a Chart.yaml with none, which renders the same Secrets. lore-api's side
# is the umbrella chart (deploy/chart) rendered with the install values.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/install"
cp -r "$repo/deploy/install/templates" "$repo/deploy/install/values.yaml" "$work/install/"
printf 'apiVersion: v2\nname: lore-install\nversion: 0.1.0\n' >"$work/install/Chart.yaml"
yq '.["lore-platform"]' "$repo/deploy/install/values.yaml" >"$work/install-platform.yaml"

fail=0
ok() { echo "  ok: $1"; }
bad() { echo "  FAILED: $1" >&2; fail=1; }

token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
base=(--set secrets.githubApp.appId=1 --set secrets.githubApp.privateKey=k --set secrets.githubApp.installationId=2
	--set secrets.githubApp.clientId=a --set secrets.githubApp.clientSecret=b
	--set secrets.loreDbPassword=p --set secrets.floorDbConnectionString=c)
# The settings of lore-platform that must repeat the three of lineStart (the render stops without them).
mirror=(--set lore-platform.lore-api.lineStart.tokenSecret.name=lore-api-line-start-token
	--set 'lore-platform.lore-api.lineStart.repos={o/r,o/s}' --set lore-platform.platform.lineStart.clientNamespace=acme)
enable=(--set lineStart.enabled=true --set 'lineStart.repos={o/r,o/s}' --set lineStart.clientNamespace=acme)

install() { helm template lore "$work/install" --namespace lore-floor "${base[@]}" "$@" 2>&1; }

# secret_token <rendered> <namespace> <name>: the token of that Secret, empty if there is none
secret_token() {
	awk -v ns="$2" -v name="$3" 'BEGIN { RS = "\n---\n" }
		$0 ~ ("\nkind: Secret\n") && $0 ~ ("\n  name: " name "\n") && $0 ~ ("\n  namespace: " ns "\n") {
			n = split($0, lines, "\n"); for (i = 1; i <= n; i++) if (lines[i] ~ /^  token: /) { sub(/^  token: "?/, "", lines[i]); sub(/"$/, "", lines[i]); print lines[i] } }' <<<"$1"
}
has_line_start_secret() { grep -Eq 'name: lore(-api)?-line-start-token' <<<"$1"; }

# refused <description> <message fragment> <helm args...>: the render fails and names the setting
refused() {
	local description="$1" fragment="$2" out
	shift 2
	if out="$(install "$@")"; then bad "$description: the render succeeded"; return; fi
	if grep -qF -- "$fragment" <<<"$out"; then ok "$description"; else bad "$description: the error does not name '$fragment': $(head -c 300 <<<"$out")"; fi
}

echo "[lore] lore-install line start (off by default)"
out="$(install)"
if has_line_start_secret "$out"; then bad "defaults render a line-start Secret"; else ok "defaults render no line-start Secret"; fi

echo "[lore] enabled, secrets.create true"
out="$(install "${enable[@]}" "${mirror[@]}" --set "secrets.lineStartToken=$token")"
api="$(secret_token "$out" lore-api lore-api-line-start-token)"
client="$(secret_token "$out" acme lore-line-start-token)"
[[ -n "$api" && "$api" == "$client" ]] && ok "both Secrets exist, in lore-api and acme, with one value" || bad "Secrets: lore-api='$api' acme='$client'"
out="$(install "${enable[@]}" "${mirror[@]}")"
api="$(secret_token "$out" lore-api lore-api-line-start-token)"
client="$(secret_token "$out" acme lore-line-start-token)"
[[ ${#api} -ge 32 && "$api" == "$client" ]] && ok "a generated token is written to both Secrets" || bad "generated: lore-api='$api' acme='$client'"
out="$(install "${enable[@]}" "${mirror[@]}" --set "secrets.lineStartToken=$token\,bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")"
api="$(secret_token "$out" lore-api lore-api-line-start-token)"
client="$(secret_token "$out" acme lore-line-start-token)"
[[ "$api" == "$token,bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" && "$client" == "$token" ]] \
	&& ok "a rotated 'current,next' token goes whole to lore-api and its first item only to the client" || bad "rotation: lore-api='$api' acme='$client'"
out="$(install "${enable[@]}" --set lineStart.clientNamespace= "${mirror[@]}" --set lore-platform.platform.lineStart.clientNamespace= --set "secrets.lineStartToken=$token")"
if [[ -n "$(secret_token "$out" lore-api lore-api-line-start-token)" ]] && ! grep -q 'name: lore-line-start-token' <<<"$out"; then
	ok "an empty clientNamespace writes lore-api's Secret and no client copy"; else bad "empty clientNamespace"; fi

echo "[lore] every item of a set secrets.lineStartToken is a token of at least 32 characters"
good=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
for case in "short,$good" ",$good" "$good,short" "$good,"; do
	for create in true false; do
		refused "secrets.lineStartToken with an item that is empty or short is refused naming it (secrets.create $create)" "secrets.lineStartToken" \
			--set "secrets.create=$create" "${enable[@]}" "${mirror[@]}" --set "secrets.lineStartToken=${case//,/\\,}"
	done
done
out="$(install "${enable[@]}" "${mirror[@]}" --set "secrets.lineStartToken=$token \, $good")"
client="$(secret_token "$out" acme lore-line-start-token)"
[[ "$client" == "$token" ]] && ok "spaces around the comma are accepted and the client gets the trimmed first item" || bad "spaced rotation: acme='$client'"

echo "[lore] enabled, secrets.create false"
for create in true false; do
	refused "enabled with empty repos fails naming lineStart.repos (secrets.create $create)" "lineStart.repos" \
		--set "secrets.create=$create" --set lineStart.enabled=true "${mirror[@]}"
done
refused "a missing token Secret name fails naming it (secrets.create false)" "lore-platform.lore-api.lineStart.tokenSecret.name" \
	--set secrets.create=false "${enable[@]}" --set 'lore-platform.lore-api.lineStart.repos={o/r,o/s}' --set lore-platform.platform.lineStart.clientNamespace=acme
refused "disagreeing repos fail naming it (secrets.create false)" "lore-platform.lore-api.lineStart.repos" \
	--set secrets.create=false "${enable[@]}" --set lore-platform.lore-api.lineStart.tokenSecret.name=lore-api-line-start-token \
	--set 'lore-platform.lore-api.lineStart.repos={o/other}' --set lore-platform.platform.lineStart.clientNamespace=acme
refused "a missing client namespace in the policy values fails naming it (secrets.create false)" "lore-platform.platform.lineStart.clientNamespace" \
	--set secrets.create=false "${enable[@]}" --set lore-platform.lore-api.lineStart.tokenSecret.name=lore-api-line-start-token \
	--set 'lore-platform.lore-api.lineStart.repos={o/r,o/s}'
out="$(install --set secrets.create=false "${enable[@]}" "${mirror[@]}")"
if has_line_start_secret "$out"; then bad "secrets.create false renders a line-start Secret"; else ok "secrets.create false renders no line-start Secret"; fi

echo "[lore] lineStart.enabled is the one switch"
for create in true false; do
	refused "lineStart.enabled false with lore-platform.lore-api.lineStart.tokenSecret.name set fails naming it (secrets.create $create)" \
		"lore-platform.lore-api.lineStart.tokenSecret.name is set while lineStart.enabled is false: set lineStart.enabled: true" \
		--set "secrets.create=$create" --set lore-platform.lore-api.lineStart.tokenSecret.name=lore-api-line-start-token
	refused "lineStart.enabled false with lore-platform.lore-api.lineStart.repos set fails naming it (secrets.create $create)" \
		"lore-platform.lore-api.lineStart.repos is set while lineStart.enabled is false: set lineStart.enabled: true" \
		--set "secrets.create=$create" --set 'lore-platform.lore-api.lineStart.repos={o/r,o/s}'
	refused "lineStart.enabled false with lore-platform.platform.lineStart.clientNamespace set fails naming it (secrets.create $create)" \
		"lore-platform.platform.lineStart.clientNamespace is set while lineStart.enabled is false: set lineStart.enabled: true" \
		--set "secrets.create=$create" --set lore-platform.platform.lineStart.clientNamespace=acme
done
# The install that creates its Secrets by hand: enabled, no client namespace, the two lore-platform settings.
by_hand=(--set secrets.create=false --set lineStart.enabled=true --set 'lineStart.repos={o/r,o/s}'
	--set lore-platform.lore-api.lineStart.tokenSecret.name=lore-api-line-start-token --set 'lore-platform.lore-api.lineStart.repos={o/r,o/s}')
if out="$(install "${by_hand[@]}")" && ! has_line_start_secret "$out"; then
	ok "enabled with secrets.create false, no client namespace and the two lore-platform settings renders, writing no Secret"
else bad "enabled by hand: $(head -c 300 <<<"$out")"; fi

echo "[lore] lore-api's side (umbrella chart with the install values)"
fixture="$repo/infra/chart-ci-values/umbrella-full.yaml"
platform() { helm template lore-platform "$repo/deploy/chart" --namespace lore-floor --include-crds -f "$fixture" -f "$work/install-platform.yaml" "$@" 2>&1; }
env_of_api() { awk 'BEGIN { RS = "\n---\n" } /\nkind: Deployment\n/ && /\n  name: lore-api\n/ { print }' <<<"$1"; }
out="$(platform)"
if grep -q 'LORE_LINE_START_' <<<"$out"; then bad "install defaults put LORE_LINE_START_* on a workload"; else ok "install defaults render no LORE_LINE_START_* env"; fi
out="$(platform "${mirror[@]/lore-platform./}")"
api="$(env_of_api "$out")"
if grep -q 'name: LORE_LINE_START_TOKEN' <<<"$api" && grep -q 'name: lore-api-line-start-token' <<<"$api" && grep -q 'value: "o/r,o/s"' <<<"$api"; then
	ok "lore-api's Deployment carries LORE_LINE_START_TOKEN and LORE_LINE_START_REPOS (also when the install chart writes no Secret: secrets.create does not reach lore-api)"; else bad "lore-api env"; fi
out="$(platform --set lore-api.lineStart.tokenSecret.name=lore-api-line-start-token --set 'lore-api.lineStart.repos={o/r,o/s}')"
api="$(env_of_api "$out")"
if grep -q 'name: LORE_LINE_START_TOKEN' <<<"$api" && grep -q 'name: LORE_LINE_START_REPOS' <<<"$api" \
	&& grep -qF '\"name\":\"lore-api-line-start-token\"' <<<"$out"; then
	ok "the install that creates its Secrets by hand gives lore-api both env vars and requires lore-api-line-start-token before an upgrade"
else bad "by hand: lore-api env or the pre-upgrade list"; fi
for entry in 'o/r s' 'o' 'o/r/x' 'o,r/s' '/r'; do
	if out="$(platform --set lore-api.lineStart.tokenSecret.name=lore-api-line-start-token --set "lore-api.lineStart.repos={${entry//,/\\,}}")"; then
		bad "repos entry '$entry' is refused"
	elif grep -qF "lineStart.repos" <<<"$out" && grep -qF "${entry}" <<<"$out"; then ok "repos entry '$entry' is refused naming it"; else bad "repos entry '$entry': error does not name it"; fi
done

echo "[lore] lore-api's network policy"
np() { platform --set platform.networkPolicies.enabled=true "$@"; }
from_api() { awk 'BEGIN { RS = "\n---\n" } /name: allow-lore-api\n/ { print }' <<<"$1" | grep -c 'kubernetes.io/metadata.name: acme' || true; }
[[ "$(from_api "$(np --set platform.lineStart.clientNamespace=acme)")" == 1 ]] && ok "the client namespace is let into lore-api" || bad "client namespace missing from lore-api's policy"
dup="$(np --set platform.lineStart.clientNamespace=lore-ui | awk 'BEGIN { RS = "\n---\n" } /name: allow-lore-api\n/ { print }' | grep -c 'kubernetes.io/metadata.name: lore-ui' || true)"
[[ "$dup" == 1 ]] && ok "lore-ui appears once in lore-api's callers" || bad "lore-ui appears $dup times"

if [[ "$fail" -ne 0 ]]; then
	echo "lore-install line-start check FAILED" >&2
	exit 1
fi
echo "lore-install line-start check passed."
