{{/* The Secrets and keys the gateway cannot start without (see lore-api's _required-secrets.tpl); mirrors deployment.yaml. Takes a context with this chart's .Values. */}}
{{- define "lore-mcp-gateway.requiredSecrets" -}}
{{- $ns := .Values.namespace -}}
{{- if .Values.ingestTokenSecret.name }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.ingestTokenSecret.name | quote }}, key: {{ .Values.ingestTokenSecret.key | quote }}}
{{- end }}
{{- if .Values.gatewayTokenSecret.name }}
- {namespace: {{ $ns | quote }}, name: {{ .Values.gatewayTokenSecret.name | quote }}, key: {{ .Values.gatewayTokenSecret.key | quote }}}
{{- end }}
{{- range .Values.imagePullSecrets }}
- {namespace: {{ $ns | quote }}, name: {{ .name | quote }}}
{{- end }}
{{- end -}}
