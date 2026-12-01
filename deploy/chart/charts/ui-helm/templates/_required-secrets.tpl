{{/* The Secret and key the UI and its migration Job cannot start without (see lore-api's _required-secrets.tpl); mirrors deployment.yaml and migrate-job.yaml. Takes a context with this chart's .Values. */}}
{{- define "lore-ui.requiredSecrets" -}}
{{- $ns := .Values.namespace -}}
- {namespace: {{ $ns | quote }}, name: {{ .Values.dbPasswordSecret.name | quote }}, key: {{ .Values.dbPasswordSecret.key | quote }}}
{{- range .Values.imagePullSecrets }}
- {namespace: {{ $ns | quote }}, name: {{ .name | quote }}}
{{- end }}
{{- end -}}
