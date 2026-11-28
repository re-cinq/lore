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
