{{/*
Shared environment block for the lore-stations Deployment. Its plain entries
are `env` plus GITHUB_ORG and GITHUB_ORGS from global.github (lore.plainEnv).

Usage:
  env:
    {{- include "lore-stations.env" . | nindent 12 }}
*/}}
{{- define "lore-stations.env" -}}
{{- include "lore.plainEnv" (list "lore-stations" .) }}
{{- if .Values.ingestUrl }}
- name: LORE_INGEST_URL
  value: {{ .Values.ingestUrl | quote }}
{{- end }}
- name: LORE_DB_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ .Values.dbPasswordSecret.name }}
      key: {{ .Values.dbPasswordSecret.key }}
- name: LORE_INGEST_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ .Values.ingestTokenSecret.name }}
      key: {{ .Values.ingestTokenSecret.key }}
{{- if .Values.stationTokenSecret }}
- name: LORE_STATION_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ .Values.stationTokenSecret.name }}
      key: {{ .Values.stationTokenSecret.key }}
      optional: true
{{- end }}
- name: GITHUB_APP_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.githubAppSecret.name }}
      key: {{ .Values.githubAppSecret.appIdKey }}
- name: GITHUB_APP_PRIVATE_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.githubAppSecret.name }}
      key: {{ .Values.githubAppSecret.privateKeyKey }}
- name: GITHUB_APP_INSTALLATION_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.githubAppSecret.name }}
      key: {{ .Values.githubAppSecret.installationIdKey }}
      optional: true
{{- /* The lore-reviewer App the auto-merge loop approves as. Optional: until the
       secret is mirrored (enable_lore_reviewer) the pod starts without it, and
       the loop parks the pull requests Lore's own App opened. */}}
- name: LORE_REVIEWER_APP_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.loreReviewerSecret.name }}
      key: {{ .Values.loreReviewerSecret.appIdKey }}
      optional: true
- name: LORE_REVIEWER_APP_PRIVATE_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.loreReviewerSecret.name }}
      key: {{ .Values.loreReviewerSecret.privateKeyKey }}
      optional: true
- name: LORE_REVIEWER_APP_INSTALLATION_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.loreReviewerSecret.name }}
      key: {{ .Values.loreReviewerSecret.installationIdKey }}
      optional: true
{{- if .Values.floor.enabled }}
- name: FLOOR_API_URL
  value: {{ .Values.floor.apiUrl | quote }}
- name: FLOOR_SERVICE_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ .Values.floor.serviceTokenSecret.name }}
      key: {{ .Values.floor.serviceTokenSecret.key }}
{{- end }}
{{- if .Values.anthropicKeySecret }}
- name: ANTHROPIC_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.anthropicKeySecret.name }}
      key: {{ .Values.anthropicKeySecret.key }}
      optional: true
{{- end }}
{{- if .Values.openaiKeySecret }}
- name: OPENAI_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.openaiKeySecret.name }}
      key: {{ .Values.openaiKeySecret.key }}
      optional: true
{{- end }}
{{- if .Values.slackBotTokenSecret }}
# For the stations that post to Slack (escalation notify, the daily digest).
# Optional: without it those stations report the missing token instead of posting.
- name: LORE_SLACK_BOT_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ .Values.slackBotTokenSecret.name }}
      key: {{ .Values.slackBotTokenSecret.key }}
      optional: true
{{- end }}
{{- if .Values.anthropicAdminKeySecret }}
# The Anthropic ORG admin key, for the anthropic-cost-sync station (#1348,
# moved here from lore-api in #1522). Distinct from the API key above: it reads
# the billing reports and mints nothing. Optional — an unset key makes the sync
# report a skip rather than fail.
- name: ANTHROPIC_ADMIN_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.anthropicAdminKeySecret.name }}
      key: {{ .Values.anthropicAdminKeySecret.key }}
      optional: true
{{- end }}
{{- end -}}
