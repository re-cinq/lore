{{- /*
The same file sits in every Lore subchart (scripts/check-lore-platform-render.sh
fails when the copies differ), so each one still renders on its own.
*/ -}}

{{- define "lore.scheduling" -}}
{{- $global := .Values.global | default dict -}}
{{- with .Values.nodeSelector | default $global.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations | default $global.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{- /*
Identity and bookkeeping for a pod, as plain labels and annotations: the chart's
own podLabels / podAnnotations over global.podLabels / global.podAnnotations.
Whatever a cluster binds a workload identity with (a label on the pod, an
annotation on the ServiceAccount) is a value; nothing here knows a cloud.
*/ -}}
{{- define "lore.podLabels" -}}
{{- $global := .Values.global | default dict -}}
{{- with merge (dict) (.Values.podLabels | default dict) ($global.podLabels | default dict) }}
{{- toYaml . }}
{{- end }}
{{- end -}}

{{- define "lore.podAnnotations" -}}
{{- $global := .Values.global | default dict -}}
{{- with merge (dict) (.Values.podAnnotations | default dict) ($global.podAnnotations | default dict) }}
{{- toYaml . }}
{{- end }}
{{- end -}}

{{- define "lore.podSettings" -}}
{{- include "lore.scheduling" . }}
{{- if .Values.hardened }}
securityContext:
  runAsNonRoot: true
  runAsUser: {{ .Values.runAsUser | default 1000 }}
  runAsGroup: {{ .Values.runAsUser | default 1000 }}
  seccompProfile:
    type: RuntimeDefault
{{- end }}
{{- end -}}

{{- define "lore.containerSecurityContext" -}}
{{- if .Values.hardened }}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities:
    drop: ["ALL"]
{{- end }}
{{- end -}}

{{- define "lore.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag }}{{ with .Values.image.digest }}@{{ . }}{{ end }}
{{- end -}}

{{/*
Stops the render when Lore's own calls go to an OpenAI-compatible endpoint with
no model: the service would start healthy and fail at the first model call.
Usage: {{ include "lore.requireFactModel" (list "lore-api" .Values.env) }}
*/}}
{{- define "lore.requireFactModel" -}}
{{- $service := index . 0 -}}
{{- $env := index . 1 | default dict -}}
{{- if and (eq (toString (index $env "LORE_LLM_PROVIDER" | default "")) "openai") (not (index $env "LORE_FACT_MODEL")) -}}
{{- fail (printf "%s: env.LORE_FACT_MODEL is required when env.LORE_LLM_PROVIDER is openai; set it to the model or deployment name Lore's own calls use" $service) -}}
{{- end -}}
{{- end -}}

{{/*
LORE_RELEASE, the release this service runs, when its image tag is one
(vMAJOR.MINOR.PATCH, as the install chart stamps it); a commit tag renders
nothing, and pack sync then accepts a pack's lines unverified.
Usage: {{- include "lore.releaseEnv" . | nindent 12 }}
*/}}
{{- define "lore.releaseEnv" -}}
{{- if regexMatch "^v[0-9]+\\.[0-9]+\\.[0-9]+$" (toString .Values.image.tag) }}
- name: LORE_RELEASE
  value: {{ .Values.image.tag | quote }}
{{- end }}
{{- end -}}

{{/*
The plain env entries of a workload: the chart's own `env` map, with GITHUB_ORG
and GITHUB_ORGS from global.github. global.github.org is the install's main
GitHub organization and global.github.orgs the optional list of every
organization it serves (a YAML list, or one comma-separated string), rendered
comma-joined and as written; an empty or absent list renders no GITHUB_ORGS.
Once global.github sets either, it alone decides both variables, so every
workload that reads them gets the same two values: a chart's own `env` entry of
either name is never rendered then, and the render stops when it names
something global.github does not (a different organization or set of
organizations, or one global.github leaves unset; logins compared trimmed and
without letter case, lists without order or repeats). With global.github unset
the chart's own `env` renders as it always did. The render also stops when the
list does not contain the main organization, the rule lore-api checks at start.
Usage: {{- include "lore.plainEnv" (list "lore-api" .) | nindent 12 }}
*/}}
{{- define "lore.plainEnv" -}}
{{- $service := index . 0 -}}
{{- $root := index . 1 -}}
{{- $github := ($root.Values.global | default dict).github | default dict -}}
{{- $listed := $github.orgs | default list -}}
{{- if kindIs "string" $listed -}}
{{- $listed = splitList "," $listed -}}
{{- end -}}
{{- $logins := list -}}
{{- range $listed -}}
{{- with (toString . | trim) -}}
{{- $logins = append $logins . -}}
{{- end -}}
{{- end -}}
{{- $shared := dict -}}
{{- with ($github.org | default "" | toString | trim) -}}
{{- $_ := set $shared "GITHUB_ORG" . -}}
{{- end -}}
{{- if $logins -}}
{{- $_ := set $shared "GITHUB_ORGS" (join "," (uniq $logins)) -}}
{{- end -}}
{{- $own := $root.Values.env | default dict -}}
{{- $ownOrg := index $own "GITHUB_ORG" | default "" | toString | trim -}}
{{- $sharedOrg := index $shared "GITHUB_ORG" | default "" -}}
{{- $ownOrgs := index $own "GITHUB_ORGS" | default "" | toString | trim -}}
{{- $ownSet := list -}}
{{- range splitList "," $ownOrgs -}}
{{- with (trim . | lower) -}}
{{- $ownSet = append $ownSet . -}}
{{- end -}}
{{- end -}}
{{- $sharedSet := list -}}
{{- range $logins -}}
{{- $sharedSet = append $sharedSet (lower .) -}}
{{- end -}}
{{- $env := $own -}}
{{- if $shared -}}
{{- /* A list with no main organization is refused below, whatever the chart's own env says. */ -}}
{{- if and $ownOrg $sharedOrg (ne (lower $ownOrg) (lower $sharedOrg)) -}}
{{- fail (printf "%s: env.GITHUB_ORG is %q and global.github.org is %q: the two must agree; set the organization in global.github.org only" $service $ownOrg $sharedOrg) -}}
{{- end -}}
{{- if and $ownSet (not $sharedSet) -}}
{{- fail (printf "%s: env.GITHUB_ORGS is %q but global.github.orgs is not set: the organizations are set in global.github only; move the list to global.github.orgs" $service $ownOrgs) -}}
{{- end -}}
{{- if and $ownSet (ne (join "," (sortAlpha (uniq $ownSet))) (join "," (sortAlpha (uniq $sharedSet)))) -}}
{{- fail (printf "%s: env.GITHUB_ORGS is %q and global.github.orgs is %q: the two must agree; set the list in global.github.orgs only" $service $ownOrgs (join "," $logins)) -}}
{{- end -}}
{{- $env = merge (dict) $shared (omit $own "GITHUB_ORG" "GITHUB_ORGS") -}}
{{- end -}}
{{- $org := index $env "GITHUB_ORG" | default "" | toString | trim | lower -}}
{{- $served := list -}}
{{- range splitList "," (index $env "GITHUB_ORGS" | default "" | toString) -}}
{{- with (trim . | lower) -}}
{{- $served = append $served . -}}
{{- end -}}
{{- end -}}
{{- if and $served (not (has $org $served)) -}}
{{- fail (printf "%s: GITHUB_ORGS (global.github.orgs) must contain GITHUB_ORG (global.github.org), the main organization: %q is not one of %q" $service $org (join "," $served)) -}}
{{- end -}}
{{- range $key, $val := $env }}
- name: {{ $key }}
  value: {{ $val | quote }}
{{- end }}
{{- end -}}
