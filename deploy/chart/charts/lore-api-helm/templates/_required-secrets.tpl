{{/*
The Secrets and keys lore-api cannot start without, as a YAML list, one item per
key (an image pull Secret has no key: it only has to exist): the pre-upgrade check reads each before anything is stopped (FR-613). Each
line here mirrors a secretKeyRef of deployment.yaml that is not optional, under
the same condition; scripts/ci/chart-compat/required-secrets.mjs fails a render in which they differ.
Takes a context with this chart's .Values.
*/}}
{{- define "lore-api.requiredSecrets" -}}
{{- $ns := .Values.namespace -}}
- {namespace: {{ $ns | quote }}, name: {{ .Values.dbPasswordSecret.name | quote }}, key: {{ .Values.dbPasswordSecret.key | quote }}}
{{- if .Values.ingestTokenSecret.name }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.ingestTokenSecret.name | quote }}, key: {{ .Values.ingestTokenSecret.key | quote }}}
{{- end }}
{{- if .Values.stationTokenSecret.name }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.stationTokenSecret.name | quote }}, key: {{ .Values.stationTokenSecret.key | quote }}, equals: "station-token"}
{{- end }}
{{- if .Values.gatewayTokenSecret.name }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.gatewayTokenSecret.name | quote }}, key: {{ .Values.gatewayTokenSecret.key | quote }}}
{{- end }}
{{- if .Values.lineStart.tokenSecret.name }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.lineStart.tokenSecret.name | quote }}, key: {{ .Values.lineStart.tokenSecret.key | quote }}}
{{- end }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.githubAppSecret.name | quote }}, key: {{ .Values.githubAppSecret.appIdKey | quote }}}
- {namespace: {{ $ns | quote }}, name: {{ .Values.githubAppSecret.name | quote }}, key: {{ .Values.githubAppSecret.privateKeyKey | quote }}}
{{- if .Values.webhookSecret }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.webhookSecret.name | quote }}, key: {{ .Values.webhookSecret.key | quote }}}
{{- end }}
{{- if .Values.internalTokenSecret }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.internalTokenSecret.name | quote }}, key: {{ .Values.internalTokenSecret.key | quote }}}
{{- end }}
{{- if .Values.floor.enabled }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.floor.serviceTokenSecret.name | quote }}, key: {{ .Values.floor.serviceTokenSecret.key | quote }}}
- {namespace: {{ $ns | quote }}, name: {{ .Values.floor.gitCredentialTokenSecret.name | quote }}, key: {{ .Values.floor.gitCredentialTokenSecret.key | quote }}}
{{- end }}
{{- range .Values.imagePullSecrets }}
- {namespace: {{ $ns | quote }}, name: {{ .name | quote }}}
{{- end }}
{{- end -}}

{{/* The names of the Secrets in a list of required keys, each once, as a JSON array: the resourceNames of the Role that lets the check read them. */}}
{{- define "lore.requiredSecretNames" -}}
{{- $names := list -}}
{{- range . -}}
{{- $names = append $names .name -}}
{{- end -}}
{{- $names | uniq | sortAlpha | toJson -}}
{{- end -}}
