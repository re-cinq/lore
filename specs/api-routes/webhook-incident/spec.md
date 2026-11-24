# Feature Specification: POST /api/webhook/incident

| Field   | Value                                                              |
|---------|-------------------------------------------------------------------|
| Feature | Incident webhook receiver (PagerDuty / Opsgenie)                  |
| Status  | In Progress                                                      |
| Created | 2026-06-10                                                       |
| Owner   | Platform Engineering                                            |
| Route   | `POST /api/webhook/incident`                                     |
| Auth    | None at the handler (router-level `webhook` rate-limit bucket; auth-exempt path — the deployment fronts it with a provider-shared secret URL) |
| Module  | `mcp-server/src/api/routes/webhooks.ts` (`handleIncidentWebhook`) |

POST /api/webhook/incident receives PagerDuty, Opsgenie, or direct incident payloads, normalizes them, and upserts each into a repo's settings as a FIFO list of the ten most recent so context assembly can surface active incidents.

## Problem Statement

`lore_assemble_context` surfaces recent production incidents at priority 1 so agents
know a service is on fire before they touch it. Incident sources (PagerDuty,
Opsgenie, or a direct caller) POST an incident here; the endpoint normalizes the
payload and upserts it into `lore.repos.settings.incidents`, keeping the 10 most
recent FIFO. The route sits under the `/api/webhook/*` prefix, so the router
exempts it from bearer-scope auth and rate-limits it in the `webhook` bucket;
unlike the GitHub and Slack receivers it carries **no HMAC verification at the
handler** — the body shape is the only gate (`repo` must resolve).

## Interface

Registered in the route table ([registration](../../../apps/lore-api/src/app/build-server.ts)).

- **Method + path**: `POST /api/webhook/incident`
- **Auth**: none at the handler. The router exempts `/api/webhook/*` from
  bearer-scope auth ([auth exemption @6a2cb9b7](../../../apps/lore-api/src/transport/routes/webhooks/webhook-incident.ts#L137))
  and applies the `webhook` rate-limit bucket. There is no signature check —
  the only required field is a resolvable repo.
- **Request body** (JSON) — either a direct entry or a provider envelope:
  - Direct: `{repo, title?, severity?, date?, resolved?, url?}`.
  - Envelope: `{incident: {repo? | service.name?, title? | summary?, severity? | urgency?, date?, resolved? | status?, url? | html_url?}}`.
- **Response**: `200 {ok:true, repo}` on upsert; `400` no resolvable repo;
  `500` parse/DB error; `503` pool unavailable.

## Behavior

1. **Pool gate** — null pool → `503 {error:"database not available"}`.
2. **Parse** the raw body as JSON (parse failure is caught → `500`).
3. **Unwrap** the envelope: `incident = payload.incident || payload`.
4. **Resolve repo** — `incident.repo || incident.service?.name`; absent →
   `400 {error:"required: repo (or incident.repo)"}`.
5. **Normalize entry**:
   - `title` ← `incident.title || incident.summary || "Unknown incident"`.
   - `severity` ← `incident.severity || incident.urgency || "unknown"`.
   - `date` ← `incident.date || new Date().toISOString()`.
   - `resolved` ← `incident.resolved || incident.status === "resolved" || false`.
   - `url` ← `incident.url || incident.html_url || null`.
6. **Upsert (FIFO ≤ 10)** — `UPDATE lore.repos SET settings = jsonb_set(...,
   '{incidents}', …)` appending the new entry, `ORDER BY date DESC LIMIT 10`,
   scoped `WHERE full_name = repo`. Then `200 {ok:true, repo}`.
7. Any thrown error in the try block → `500 {error: message}`.

**Env vars**: none (DB pool only).

## Output

| Branch | Status | Body |
|--------|--------|------|
| Pool null | 503 | `{"error":"database not available"}` |
| No repo resolvable | 400 | `{"error":"required: repo (or incident.repo)"}` |
| Upsert ok | 200 | `{"ok":true,"repo":"{full_name}"}` |
| Parse/DB error | 500 | `{"error":"{message}"}` |

## Dependencies & side effects

- DB: `UPDATE lore.repos.settings.incidents` (the only side effect; FIFO ≤ 10).
- No external calls, no signature helper, no agent fan-out.

## Acceptance Criteria

A null pool returns 503 and an unresolvable repo returns 400. ([validated by returns 503 when the pool is null @da9a612b](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L150), [`returns 400 when no repo can be resolved` @e12ec8d2](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L124))

A direct-format incident upserts and returns `{ok:true, repo}`. ([validated by `upserts a direct-format incident` @35fb9aaf](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L196))

A PagerDuty/Opsgenie envelope resolves repo from `incident.service.name` and maps `summary`/`urgency`/`status`/`html_url` onto the entry. ([validated by `maps a PagerDuty/Opsgenie envelope` @9736cec4](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L208))

`status:"resolved"` derives `resolved:true` and the upsert SQL caps the list at 10 (FIFO). ([validated by `derives resolved=true from status resolved and writes a FIFO-capped entry` @0d3747a2](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L228))

Missing `title`/`severity` default to `"Unknown incident"`/`"unknown"` with `resolved:false`. ([validated by `defaults title and severity when neither incident field is present` @7d2358ff](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L243))

A DB failure and a malformed JSON body both return 500; a non-`Error` rejection from the upsert is shaped to a generic `"internal error"` message. ([validated by `returns 500 when the upsert throws` @31747935](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L157), [`returns 500 with a generic message when the upsert rejects a non-Error` @8fe47804](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L166))

The handler authenticates the caller: an unconfigured secret-and-token returns 503; missing credentials, a mismatched bearer token, and a non-matching HMAC signature each return 401; a matching bearer token, a valid PagerDuty HMAC signature (including one among a rotated comma-delimited list, or one sent as a repeated header using only the first value), and the `?token=` query fallback are all accepted; a presented token is compared with `LORE_INCIDENT_WEBHOOK_TOKEN`, and a signature with the expected one, in constant time through the shared `secretEquals`. ([validated by compares a presented bearer with LORE_INCIDENT_WEBHOOK_TOKEN through the constant-time secretEquals @4a1efa56](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L80), [validated by compares a PagerDuty signature with the expected one through the constant-time secretEquals @f493d951](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L93), [validated by `returns 503 when neither secret nor token is configured` @8e8c3901](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L56), [`returns 401 when no credentials are presented` @8d8bbba6](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L64), [`returns 401 when the bearer token does not match` @26d30609](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L71), [`returns 401 when the HMAC signature does not match` @f41f5de7](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L137), [`accepts a valid PagerDuty HMAC signature` @d313a7d6](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L107), [`accepts one signature among a rotated comma-delimited list` @298939ce](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L122), [`accepts a PagerDuty signature sent as a repeated header, using only the first value` @ff74ef8d](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L213), [`accepts the token via the ?token= query fallback` @ee2f5080](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L148))

Input is validated before upsert: a garbage JSON body returns 400, a non-ISO `date` returns 400, and a body exceeding the 1 MB cap returns 413. ([validated by `returns 400 on a garbage JSON body` @a7cb36d9](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L137), [`returns 400 when the date is not a valid ISO string` @2d9d82f0](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L131), [`returns 413 when the body exceeds the 1 MB cap` @7a5f503e](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L144))

A future `date` is clamped to now so it cannot pin the FIFO list. ([validated by `clamps a future date to now so it cannot pin the FIFO list` @93fb5445](apps/lore-api/src/transport/routes/webhooks/webhook-incident.test.ts#L257))

## Out of Scope

- Provider webhook configuration (PagerDuty/Opsgenie subscription setup).
- How `lore_assemble_context` reads and ranks `settings.incidents`.
- Any signature/auth enforcement (the handler has none — gated only by the
  shared-secret URL the deployment exposes and the `webhook` rate-limit bucket).
