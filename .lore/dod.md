# Definition of Done

> A person who signs in or mints a token at the moment they are found removed ends with no session and no token.

**Strategy: `direct`** — `buildServer`, `/api/auth/callback`, `/api/auth/redeem`, `/api/tokens`, `revokePersonAccess`, and `makerStillMember` already expose the full HTTP sign-in, token-minting, and PostgreSQL advisory-lock (`pg_advisory_xact_lock`) seams against PostgreSQL and `globalThis.fetch`.

The red/green bar is CI's to show because PostgreSQL is not running in this pod; the CI job that runs these tests is `Integration Tests / integration` (`.github/workflows/test-integration.yml`, step `Run integration tests`).

## Done when these pass

- [ ] **leaves a person with no active session when sign-in finishes concurrently with or after the person is found removed** — proves concurrent and late `/api/auth/redeem` calls racing with `makerStillMember` finding the person removed leave zero unrevoked sessions for that person while keeping bystander org members intact
  `apps/lore-api/src/integration-tests/removal-race-sc032.acceptance.test.ts`
- [ ] **leaves a person with no active session and no active minted token when POST /api/tokens runs at the moment the person is found removed** — proves concurrent `POST /api/tokens` from a fresh session racing with removal and direct `POST /api/tokens` from a stale session both leave zero active sessions and zero active minted tokens for the removed person
  `apps/lore-api/src/integration-tests/removal-race-sc032.acceptance.test.ts`
- [ ] **blocks concurrent sign-in and token mint on the person's PostgreSQL advisory lock until removal commits, then rejects both with 401 and writes no active row** — proves `/api/auth/redeem` and `POST /api/tokens` serialize on `pg_advisory_xact_lock($1::bigint)` against real PostgreSQL, reject with 401 once removal commits, and leave zero active rows
  `apps/lore-api/src/integration-tests/removal-race-sc032.acceptance.test.ts`

## Facets

- [ ] Run `apps/lore-api/src/integration-tests/removal-race-sc032.acceptance.test.ts` against CI's PostgreSQL in `Integration Tests / integration` and fix any real-DB, lock-ordering, or caller integration failure it surfaces
- [ ] Verify the `SC-032` links in `specs/github-decides-repo-access/spec.md` resolve and pass `pr-checks` + `test-integration`

## Out of scope

- Revocation via the `github_app_authorization` webhook event (`FR-391`, `FR-435`, tracked separately)
- Other success criteria from #79 (`SC-003`, `SC-004`, `SC-005`, `SC-006`, `SC-007`, `SC-011`, `SC-021`, `SC-022`, `SC-023`, `SC-026`, `SC-031`)
