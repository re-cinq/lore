{{/*
The line-start settings that must agree (lineStart.enabled, the one switch): checked
whether or not this chart writes Secrets, so an install with secrets.create false
stops too. Enabled, the lore-platform settings must repeat lineStart's; off, they
must be empty.
Takes the root context.
*/}}
{{- define "lore-install.lineStartChecks" -}}
{{- $root := . -}}
{{- /* A set token is one or, while rotated, several ("current,next"): each is a bearer of its own, and the client is given the first. The value is never printed. */ -}}
{{- range splitList "," ($root.Values.secrets.lineStartToken | default "") -}}
{{- if and $root.Values.secrets.lineStartToken (lt (len (trim .)) 32) -}}
{{- fail "secrets.lineStartToken: every comma-separated token must be at least 32 characters, and none may be empty" -}}
{{- end -}}
{{- end -}}
{{- if $root.Values.lineStart.enabled -}}
{{- $lineStartRepos := $root.Values.lineStart.repos | default list }}
{{- if not $lineStartRepos }}
{{- fail "lineStart.repos must name at least one owner/name when lineStart.enabled" }}
{{- end }}
{{- $loreApiValues := index $root.Values "lore-platform" "lore-api" }}
{{- $lineStartValues := $loreApiValues.lineStart | default dict }}
{{- if ne (($lineStartValues.tokenSecret | default dict).name | default "") "lore-api-line-start-token" }}
{{- fail "lineStart.enabled also needs lore-platform.lore-api.lineStart.tokenSecret.name: lore-api-line-start-token, or lore-api never reads the token" }}
{{- end }}
{{- if ne (join "," ($lineStartValues.repos | default list)) (join "," $lineStartRepos) }}
{{- fail "lineStart.enabled also needs lore-platform.lore-api.lineStart.repos equal to lineStart.repos, or lore-api accepts other repositories than the ones named" }}
{{- end }}
{{- $clientNamespace := $root.Values.lineStart.clientNamespace }}
{{- if ne (((index $root.Values "lore-platform" "platform").lineStart | default dict).clientNamespace | default "") ($clientNamespace | default "") }}
{{- fail "lineStart.clientNamespace also needs lore-platform.platform.lineStart.clientNamespace set to the same namespace, or its network policy rule is missing" }}
{{- end }}
{{- else -}}
{{- /* lineStart.enabled is the one switch: lore-api reads the token and the list, and its network policy admits the client, from the lore-platform settings alone, so off must leave them empty. */ -}}
{{- $lineStartValues := (index $root.Values "lore-platform" "lore-api").lineStart | default dict }}
{{- $offHint := "set lineStart.enabled: true to switch line starts on, or clear it to keep them off" }}
{{- if ($lineStartValues.tokenSecret | default dict).name }}
{{- fail (printf "lore-platform.lore-api.lineStart.tokenSecret.name is set while lineStart.enabled is false: %s" $offHint) }}
{{- end }}
{{- if $lineStartValues.repos }}
{{- fail (printf "lore-platform.lore-api.lineStart.repos is set while lineStart.enabled is false: %s" $offHint) }}
{{- end }}
{{- if ((index $root.Values "lore-platform" "platform").lineStart | default dict).clientNamespace }}
{{- fail (printf "lore-platform.platform.lineStart.clientNamespace is set while lineStart.enabled is false: %s" $offHint) }}
{{- end }}
{{- end -}}
{{- end -}}

{{/*
In-cluster addresses in values.yaml are derived from the release name and
namespace, so both are fixed.
*/}}
{{- define "lore-install.checks" -}}
{{- if or (ne .Release.Name "lore") (ne .Release.Namespace "lore-floor") -}}
{{- fail "the release must be named lore and live in lore-floor: helm upgrade --install lore oci://ghcr.io/re-cinq/charts/lore-install -n lore-floor -f <values>" -}}
{{- end -}}
{{- include "lore-install.noPlaceholders" (dict "path" "" "values" .Values) -}}
{{- include "lore-install.lineStartChecks" . -}}
{{- if .Values.utopia.enabled -}}
{{- $oidc := (.Values.global | default dict).oidc | default dict -}}
{{- if not $oidc.issuer -}}
{{- fail "global.oidc.issuer is required while utopia.enabled is true (for Microsoft Entra ID: https://login.microsoftonline.com/<tenant id>/v2.0)" -}}
{{- end -}}
{{- if not $oidc.allowedDomains -}}
{{- fail "global.oidc.allowedDomains is required while utopia.enabled is true: the email domains that may sign in" -}}
{{- end -}}
{{- if or (ne (.Values.utopia.oidc.issuer | default "") $oidc.issuer) (ne (.Values.utopia.oidc.allowedDomains | default "") $oidc.allowedDomains) -}}
{{- fail "utopia.oidc.issuer and utopia.oidc.allowedDomains must repeat global.oidc until Utopia reads the shared block" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
One Secret. A hook, so it exists before the floor's and Lore's own pre-install
jobs read it.
Takes: namespace, name, data (a map of plain strings), and optionally type.
*/}}
{{- define "lore-install.secret" -}}
---
apiVersion: v1
kind: Secret
metadata:
  name: {{ .name }}
  namespace: {{ .namespace }}
  labels:
    lore-install.re-cinq.com/managed: "true"
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-weight: "-20"
    helm.sh/resource-policy: keep
type: {{ .type | default "Opaque" }}
stringData:
  {{- range $key, $value := .data }}
  {{- /* An unquoted number in a values file (appId: 1234567) is a float to Helm,
         which would print it as 1.234567e+06. */}}
  {{ $key }}: {{ ternary ($value | int64 | toString) ($value | toString) (kindIs "float64" $value) | quote }}
  {{- end }}
{{- end -}}

{{- define "lore-install.dockerconfigjson" -}}
{{- $auth := printf "%s:%s" .username .token | b64enc -}}
{{- dict "auths" (dict "ghcr.io" (dict "username" .username "password" .token "auth" $auth)) | toJson -}}
{{- end -}}

{{/*
One secret value. Takes: setting (the values key, for messages), provided (what
the installer set), namespace, name and key (where an earlier install left it),
generate (true: make one when nothing else gives it), length (of a generated
one) and hex (true: generate 64 hexadecimal characters, 32 bytes) and minLength.
In order: the installer's value; the value already in the cluster, so a rotation
done outside Helm survives an upgrade; a generated one; else the install stops.
*/}}
{{- define "lore-install.value" -}}
{{- if .provided -}}
{{- if lt (len .provided) (int (.minLength | default 0)) -}}
{{- fail (printf "%s is %d characters; it must be at least %d (openssl rand -hex 32)" .setting (len .provided) (int .minLength)) -}}
{{- end -}}
{{- .provided -}}
{{- else -}}
{{- $existing := lookup "v1" "Secret" .namespace .name -}}
{{- if and $existing $existing.data (hasKey $existing.data .key) -}}
{{- index $existing.data .key | b64dec -}}
{{- else if and .generate .ed25519 -}}
{{- genPrivateKey "ed25519" -}}
{{- else if and .generate .hex -}}
{{- sha256sum (randAlphaNum 48) -}}
{{- else if .generate -}}
{{- randAlphaNum (int (.length | default 48)) -}}
{{- else -}}
{{- fail (printf "%s is required" .setting) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Fails when any value of the release still holds a CHANGE-ME placeholder, inside
lists too (the ingress hosts are a list). Takes: path and values, a map or a list.
*/}}
{{- define "lore-install.noPlaceholders" -}}
{{- $path := .path -}}
{{- range $key, $value := .values -}}
{{- /* Helm copies `global` into every subchart's values; report it once, at the top. */ -}}
{{- if and $path (eq (toString $key) "global") -}}
{{- else if or (kindIs "map" $value) (kindIs "slice" $value) -}}
{{- include "lore-install.noPlaceholders" (dict "path" (printf "%s%v." $path $key) "values" $value) -}}
{{- else if and (kindIs "string" $value) (contains "CHANGE-ME" $value) -}}
{{- fail (printf "%s%v still holds the placeholder CHANGE-ME" $path $key) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The cluster cannot be read: helm template, or helm install --dry-run without
=server. lookup then answers nothing, so a Secret that is not rendered cannot
be told from one that is not there. Prints "true" offline, nothing otherwise.
*/}}
{{- define "lore-install.offline" -}}
{{- if not (lookup "v1" "Namespace" "" "kube-system") -}}true{{- end -}}
{{- end -}}

{{/*
Writes one Secret, or leaves it to whoever made it. Takes everything
lore-install.secret takes, plus:
  setting   the values key of the group, for messages
  inputs    a map of what the installer set for it (key name to value)
  kind      "required": empty inputs mean the Secret is the installer's own, and
            the install stops when it is not there; set inputs must all be set.
            "generated": empty inputs mean a Secret this chart made keeps its
            value, one the installer made is left alone, and an absent one is
            generated.
  offline   the result of lore-install.offline
The Secret this chart writes carries the label lore-install.re-cinq.com/managed.
*/}}
{{- define "lore-install.groupSecret" -}}
{{- $provided := false -}}
{{- $missing := list -}}
{{- range $key, $value := .inputs -}}
{{- if $value -}}{{- $provided = true -}}{{- else -}}{{- $missing = append $missing $key -}}{{- end -}}
{{- end -}}
{{- if and $provided (eq .kind "required") $missing -}}
{{- fail (printf "%s is set only in part: %s are empty" .setting (join ", " (sortAlpha $missing))) -}}
{{- end -}}
{{- $existing := lookup "v1" "Secret" .namespace .name -}}
{{- $write := false -}}
{{- if $provided -}}
{{- $write = true -}}
{{- else if $existing -}}
{{- $write = and (eq .kind "generated") (hasKey ($existing.metadata.labels | default dict) "lore-install.re-cinq.com/managed") -}}
{{- else if eq .kind "generated" -}}
{{- $write = true -}}
{{- else if not .offline -}}
{{- fail (printf "Secret %s/%s does not exist: set %s, or create it yourself with the keys %s" .namespace .name .setting (join ", " (sortAlpha (keys .data)))) -}}
{{- end -}}
{{- if $write }}
{{ include "lore-install.secret" . }}
{{- end -}}
{{- end -}}
