# Feature Specification: lore_ingest_files MCP Tool

| Field   | Value                          |
|---------|--------------------------------|
| Feature | lore_ingest_files MCP Tool          |
| Status  | In Progress                    |
| Created | 2026-06-10                     |
| Owner   | Platform Engineering           |
| Tool    | `lore_ingest_files`                 |
| Module  | Repo (`repo/ingest-files.ts`)         |
| Scope   | shared                         |

`lore_ingest_files` pushes specific repo files into Lore's context store on demand — resolving the repo and commit locally and proxying the embed work to the GKE ingest API — so a just-merged ADR or CLAUDE.md is searchable without waiting for nightly ingestion.

## Problem Statement

Nightly ingestion picks up a repo's content on a schedule, but a developer who
just merged a key file (a new ADR, an updated CLAUDE.md) wants it searchable via
`lore_search_context` immediately. `lore_ingest_files` lets them push specific paths into
the context store on demand. The MCP server runs locally, so the tool resolves
the repo + commit locally and proxies the embed work to the GKE ingest API.

## Interface

Registered via `server.tool` ([registration](apps/mcp-server/src/transport/tools/repo/ingest-files.ts)).

- **name**: `lore_ingest_files`
- **description** (verbatim):

```text
Fetches specific repo files from GitHub, embeds them, and writes them into Lore's context store immediately so they are searchable without waiting for nightly ingestion. Returns "Ingested N files into Lore for <repo>. M errors." Use after merging a new ADR or updated CLAUDE.md to make it searchable now. Instead: to onboard a new repo use lore_onboard_repo; to search existing content use lore_search_context or lore_assemble_context.
```

### Input schema (Zod)

| Param | Type | Required | Default | Constraint / notes |
|-------|------|----------|---------|--------------------|
| `files` | string[] | yes | — | Repo-relative file paths to ingest. |
| `repo` | string | no | — | "owner/repo" format. Auto-detected from cwd git remote when omitted. |

## Behavior

1. **Repo resolution** — `resolvedRepo = repo || detectCurrentRepo()`. If both
   are empty, return the literal text
   `"Could not detect repo. Specify repo parameter (e.g., 're-cinq/my-service')."`
   *(amended 2026-10-01, #2344)* In the agent gateway, which has no checkout, a call
   with no `repo` is answered with the same "No repo given" text the context and CI
   tools use, and a `repo` that is not owner/name is rejected before any work.
   *(amended 2026-11-28)* The gateway offers the tool to no visit token and refuses a
   visit's call of it (`specs/visit-gateway-token` FR-056): a repository's CI ingests
   what merges.
   ([validated by offers a token granted context:read and context:write every tool of the agent gateway but the ten withheld from a visit token, lore_ingest_files and the making of a plan among them @0af6e8a4](apps/mcp-server/src/transport/gateway-offered-tool-routes.test.ts#L119), [validated by refuses a token granted context:write a call of lore_ingest_files before lore-api is asked @dd00e4e1](apps/mcp-server/src/transport/gateway-offered-tool-routes.test.ts#L140))
   ([validated by asks for the repo as owner/name instead of trying to detect one @77a52555](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L230))
2. **Proxy config gate** — read `LORE_API_URL` + `LORE_INGEST_TOKEN`. If either
   is missing, return the literal text
   `"Ingestion requires LORE_API_URL + LORE_INGEST_TOKEN. Run install.sh to configure."`
3. **Commit resolution** — default `commit = "HEAD"`. Only when
   `detectCurrentRepo() === resolvedRepo` (i.e. the resolved repo is the one the
   developer is actually sitting in), run `git rev-parse HEAD` (5s timeout, utf-8)
   and use the trimmed SHA. For any other repo, `"HEAD"` tells GitHub to use the
   default branch. The `git rev-parse` call is wrapped in a swallow-all
   `try/catch`.
4. **Proxy POST** — `POST {LORE_API_URL}/api/ingest` with
   `Authorization: Bearer {token}`, `Content-Type: application/json`, body
   `{ files, repo: resolvedRepo, commit }`.
5. **Non-OK response** — if `!res.ok`, parse the JSON error body (falling back to
   `{ error: res.statusText }` on a parse failure) and return
   `"Ingestion failed: {error || statusText}"`.
6. **Success envelope** — parse the JSON response and return
   `"Ingested {result.ingested || 0} files into Lore for {resolvedRepo}. {result.errors || 0} errors."`
7. Any thrown error is caught and returned as `"Error: {message}"`.

## Output

A single MCP text content block. One of, in priority order: the detect-repo text,
the config-required text, the `"Ingestion failed: …"` text, the
`"Ingested N files … M errors."` success line, or the `"Error: …"` text.
**Never throws** — every path returns text.

## Dependencies & side effects

- `detectCurrentRepo()` — reads the local git remote (used for both repo
  resolution and the local-HEAD guard).
- `node:child_process` `execSync("git rev-parse HEAD")` — only when the resolved
  repo matches the local repo.
- `fetch` to `{LORE_API_URL}/api/ingest` — the actual embed work runs server-side
  on GKE; this handler does not touch Postgres directly.
- Env: `LORE_API_URL`, `LORE_INGEST_TOKEN` (both required for the proxy).
- No direct DB writes from this process — the GKE `/api/ingest` route owns the
  chunking + embedding + chunk inserts.

## Acceptance Criteria

The handler returns the detect-repo guidance when no repo is passed and detection
returns null. ([validated by returns a detect-repo message when no repo is given and detection fails @0bc5f5ef](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L32))

The handler returns the config-required message when `LORE_API_URL` /
`LORE_INGEST_TOKEN` are unset. ([validated by returns a config-required message when LORE_API_URL / token are unset @935238a4](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L42))

The local-HEAD commit resolution, the proxy POST, and the success / failure
framing are exercised against a stubbed global `fetch`. ([validated by uses the real local HEAD commit when the detected repo matches the target @d535fa34](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L134), [validated by sends HEAD as the commit when the matching repo's directory is not a git checkout @33e4e334](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L60), [validated by surfaces the status text when a non-ok JSON response names no error @234f03ff](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L94), [validated by surfaces the status text when a non-ok ingest response is not JSON @8802bb6a](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L115), [`falls back to HEAD as the commit when the detected repo differs from the target` @d7a54142](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L165), [`surfaces a non-ok ingest response's error message` @97cceaa9](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L191), [`reports the caught error message when the ingest request itself throws` @9b2b1d22](apps/mcp-server/src/transport/tools/repo/ingest-files.test.ts#L211))

## Out of Scope

- The GKE `/api/ingest` route: chunking, Vertex embeddings, chunk inserts.
- Nightly scheduled ingestion (the cron path).
- Search over ingested content — `lore_search_context`.
