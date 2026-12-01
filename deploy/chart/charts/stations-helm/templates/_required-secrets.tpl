{{/*
The Secrets and keys the stations and their couriers cannot start without (see
lore-api's _required-secrets.tpl); mirrors _env.tpl and courier-cronjob.yaml.
The station token is listed whenever one is named: a courier cannot start
without it, the stations answer no courier and no lore-api call without it,
and it must equal the one lore-api reads. Takes a context with this chart's
.Values.
*/}}
{{- define "lore-stations.requiredSecrets" -}}
{{- $ns := .Values.namespace -}}
- {namespace: {{ $ns | quote }}, name: {{ .Values.dbPasswordSecret.name | quote }}, key: {{ .Values.dbPasswordSecret.key | quote }}}
- {namespace: {{ $ns | quote }}, name: {{ .Values.ingestTokenSecret.name | quote }}, key: {{ .Values.ingestTokenSecret.key | quote }}}
{{- if .Values.stationTokenSecret }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.stationTokenSecret.name | quote }}, key: {{ .Values.stationTokenSecret.key | quote }}, equals: "station-token"}
{{- end }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.githubAppSecret.name | quote }}, key: {{ .Values.githubAppSecret.appIdKey | quote }}}
- {namespace: {{ $ns | quote }}, name: {{ .Values.githubAppSecret.name | quote }}, key: {{ .Values.githubAppSecret.privateKeyKey | quote }}}
{{- if .Values.floor.enabled }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.floor.serviceTokenSecret.name | quote }}, key: {{ .Values.floor.serviceTokenSecret.key | quote }}}
{{- end }}
{{- range .Values.imagePullSecrets }}
- {namespace: {{ $ns | quote }}, name: {{ .name | quote }}}
{{- end }}
{{- end -}}
