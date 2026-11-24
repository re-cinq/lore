# Definition of Done

> In `libs/shared/src/work/ingest-workflow.ts` (`LORE_INGEST_WORKFLOW_CONTENT`, bumping `LORE_INGEST_WORKFLOW_VERSION`): ask GitHub for an identity token in the `ingest` job step; in `libs/shared/src/work/trace-impact-workflow.ts` (`TRACE_IMPACT_WORKFLOW_CONTENT`, bumping `TRACE_IMPACT_WORKFLOW_VERSION`): add `id-token: write`, fetch an identity token before each Lore call with a single 401 retry, and drop `LORE_INGEST_TOKEN`; in `libs/shared/src/lib/lore-tests-instruction.ts` (`LORE_TESTS_INSTRUCTION`): instruct authors to grant `id-token: write` and `contents: read` without reading `LORE_INGEST_TOKEN`; pass `vars.LORE_CI_AUTH` in each calling step.

**Strategy: `direct`** — `LORE_INGEST_WORKFLOW_CONTENT`, `TRACE_IMPACT_WORKFLOW_CONTENT`, and `LORE_TESTS_INSTRUCTION` are directly exported constants whose YAML structure and bash step scripts can be parsed and executed against a local HTTP server today.

## Done when these pass

- [x] **ingest job grants id-token write, requests an identity token with the install address as audience, and sends it on POST /api/ingest** — Verifies `LORE_INGEST_WORKFLOW_CONTENT` grants `id-token: write` and executes `Notify Lore to ingest` with `LORE_CI_AUTH=identity` and empty `LORE_INGEST_TOKEN` against a local OIDC + ingest server (FR-316).
  `libs/shared/src/work/workflow-identity-tokens.acceptance.test.ts`

- [x] **lore-tests instruction tells authors to grant id-token write and contents read and not to read LORE_INGEST_TOKEN** — Verifies `LORE_TESTS_INSTRUCTION` instructs authors to grant `id-token: write` and `contents: read` and not to read `LORE_INGEST_TOKEN` (FR-317).
  `libs/shared/src/work/workflow-identity-tokens.acceptance.test.ts`

- [x] **trace-impact workflow grants id-token write beside existing permissions and does not read LORE_INGEST_TOKEN** — Verifies `TRACE_IMPACT_WORKFLOW_CONTENT` declares `id-token: write` alongside `contents: read`, `checks: write`, `pull-requests: write` and does not reference `LORE_INGEST_TOKEN` (FR-318).
  `libs/shared/src/work/workflow-identity-tokens.acceptance.test.ts`

- [x] **each Lore-calling step in trace-impact asks GitHub for an identity token with the install address as audience before calling Lore** — Runs `Read graph baseline` and `Query Lore impact` from `TRACE_IMPACT_WORKFLOW_CONTENT` against a local OIDC + Lore server and verifies each requests an identity token with `audience=<install URL>` immediately before its Lore call (FR-369).
  `libs/shared/src/work/workflow-identity-tokens.acceptance.test.ts`

- [x] **a trace-impact step answered 401 requests a new identity token and sends the request once more** — Runs both trace-impact Lore steps against `401` responses and verifies a single fresh token request and single retry, stopping after one retry when `401` persists (FR-370).
  `libs/shared/src/work/workflow-identity-tokens.acceptance.test.ts`

- [x] **installed workflows pass vars.LORE_CI_AUTH to each step that calls Lore** — Verifies `LORE_INGEST_WORKFLOW_CONTENT` (`Notify Lore to ingest`, `Project specs and ADRs into the graph`) and `TRACE_IMPACT_WORKFLOW_CONTENT` (`Read graph baseline`, `Query Lore impact`) pass `LORE_CI_AUTH: ${{ vars.LORE_CI_AUTH }}` (FR-450).
  `libs/shared/src/work/workflow-identity-tokens.acceptance.test.ts`

## Facets

- [x] Update `LORE_INGEST_WORKFLOW_CONTENT` (`libs/shared/src/work/ingest-workflow.ts`) and bump `LORE_INGEST_WORKFLOW_VERSION`: grant `id-token: write` (with `contents: read`), pass `LORE_CI_AUTH: ${{ vars.LORE_CI_AUTH }}` to Lore-calling steps, and request an identity token from `ACTIONS_ID_TOKEN_REQUEST_URL` (`audience=${LORE_INGEST_URL}`) in `Notify Lore to ingest`; keep `.github/workflows/lore-ingest.yml`, `scripts/onboarding-templates/.github/workflows/lore-ingest.yml`, `apps/web-ui/src/lib/ingest-workflow.ts`, and `libs/shared/src/work/ingest-workflow.test.ts` in sync.
- [x] Update `TRACE_IMPACT_WORKFLOW_CONTENT` (`libs/shared/src/work/trace-impact-workflow.ts`) and bump `TRACE_IMPACT_WORKFLOW_VERSION`: add `id-token: write`, drop `LORE_INGEST_TOKEN`, pass `LORE_CI_AUTH: ${{ vars.LORE_CI_AUTH }}`, and fetch an identity token before each Lore call (`Read graph baseline` and `Query Lore impact`) with a single `401` refresh-and-retry; keep `.github/workflows/lore-trace-impact.yml`, `apps/web-ui/src/lib/trace-impact-workflow.ts`, `libs/shared/src/work/trace-impact-workflow.test.ts`, and `libs/shared/src/work/trace-impact-workflow.parity.test.ts` in sync.
- [x] Update `LORE_TESTS_INSTRUCTION` (`libs/shared/src/lib/lore-tests-instruction.ts`) to instruct authors to grant `id-token: write` and `contents: read` and not to read `LORE_INGEST_TOKEN` (and update `libs/shared/src/lib/lore-tests-instruction.test.ts` to match).

## Out of scope

- Setting `vars.LORE_CI_AUTH` during onboarding or install configuration (`FR-445` to `FR-449`, `FR-484`, `FR-485`)
- Reconciling existing repositories' workflows or deleting `LORE_INGEST_TOKEN` secrets (`FR-241` to `FR-255`)
- `apps/lore-code-trace` OIDC token handling (`FR-268` to `FR-271`, `FR-319`, `FR-320`, `FR-451`, `FR-452`)
- This repository's own `.github/workflows/lore-tests.yml` beyond parity tests for the installed workflows
