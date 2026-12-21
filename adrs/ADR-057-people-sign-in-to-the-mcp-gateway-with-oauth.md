---
adr_number: 57
title: "People sign in to the MCP gateway with OAuth, and lore-api is its authorization server"
status: draft
date: 2026-12-18
deciders: ["Manuel Fuß"]
domains: [authentication, mcp-gateway, lore-api, security]
---

# ADR-057: People sign in to the MCP gateway with OAuth, and lore-api is its authorization server

This ADR records how a person connects Claude Code, Claude Desktop or claude.ai to Lore by entering the gateway's address and choosing "Connect": the gateway asks for an OAuth access token, lore-api issues it after a consent page and the GitHub sign-in of ADR-053 and ADR-054, and the gateway calls lore-api for that person with a token of its own. It names every endpoint the sign-in adds. It amends ADR-053 (lore-api is the identity provider for one more client) and ADR-054 section 4 (a third kind of caller at the gateway).

## Context

The MCP gateway (`apps/mcp-server`, deployed as `lore-mcp-gateway`) speaks MCP over HTTP at `/mcp`. Its caller check (`apps/mcp-server/src/transport/caller-check.ts`) admits two callers: the shared static token `LORE_MCP_AUTH_TOKEN`, served on the gateway's own credential, and a visit's EdDSA gateway token that the floor signs, which the gateway forwards to lore-api (`withCallerBearer`). A person has no way in. Today a person connects through the laptop adapter, installed with `npx -y @re-cinq/lore-mcp@latest setup`, and signs it in with a pairing (`lore_sign_in`, `POST /api/auth/pairings`). That needs Node 22 and a terminal.

Claude Code, Claude Desktop and claude.ai connect to a remote MCP server by its address and sign in with the MCP authorization flow (MCP specification, Authorization, versions 2025-06-18 and 2026-07-28). The flow is OAuth 2.1 with these parts:

- The MCP server answers a request without a valid token `401` with `WWW-Authenticate: Bearer resource_metadata="…"` and serves its Protected Resource Metadata (RFC 9728), which names its authorization server. A client looks for the metadata at the path-inserted address first (`/.well-known/oauth-protected-resource/mcp`), then at the root.
- The authorization server serves its metadata (RFC 8414), requires PKCE with `S256`, and lets a client it has not met register.
- The client sends the `resource` parameter (RFC 8707), the MCP server's canonical address, on the authorization request and on the token request. The MCP server accepts only a token issued for it.
- The MCP server never passes the token it received to an upstream API. When it calls one, it uses a separate token, issued for that API.
- A server that reaches a third-party sign-in with one static client id asks the person's consent for each client before it sends them on, because the third party may skip its own consent page for a client it has seen once.

Claude's clients do the following (Claude connector documentation, Authentication, and Claude Code documentation, MCP, read 2026-12-18):

- claude.ai, Claude Desktop and Claude's mobile apps return to `https://claude.ai/api/mcp/auth_callback`. Claude Code returns to `http://localhost:<port>/callback` on a random port unless `--callback-port` fixes it. A loopback redirect is matched without its port, as RFC 8252 section 7.3 says.
- They register by Client ID Metadata Document where the authorization server advertises it, and by Dynamic Client Registration (RFC 7591) otherwise. They are public clients (`token_endpoint_auth_method` `none`).
- They refresh a token five minutes before it expires and on a `401`, and ask for a refresh token only when `offline_access` is among `scopes_supported`.
- claude.ai and Claude Desktop reach the gateway and the authorization server from Anthropic's servers, so both are on the public internet over `443`.

## Decision

### 1. lore-api is the authorization server

- **lore-api issues the tokens; the gateway only checks them.** lore-api already owns the GitHub sign-in (ADR-053, ADR-054), the session rows in `pipeline.api_tokens`, the org check (`not_in_org`) and the person's GitHub user token. The gateway holds no database pool (ADR-032) and stays that way.
- **The issuer is lore-api's public address**, the one GitHub already returns people to. Its metadata is served at the root of that host, `/.well-known/oauth-authorization-server`, so the issuer has no path.
- **The gateway's public address is a setting**, `LORE_MCP_PUBLIC_URL` (for example `https://lore-mcp.example.com/mcp`), set on the gateway and on lore-api. It is the one resource lore-api issues tokens for. The gateway is also told lore-api's public address, `LORE_API_PUBLIC_URL`, which it names as its authorization server; its own `LORE_API_URL` is the address inside the cluster. The gateway takes both or neither, `https` only (`http` for `localhost` and `127.0.0.1`). Where they are not set, the gateway behaves as today and lore-api's OAuth routes answer `404`.

### 2. The access token is a Lore session bound to the gateway

- **The access token is a `user` row in `pipeline.api_tokens`**, minted like a web UI session (same person, same GitHub user token, same `SESSION_SCOPES`, same membership checks of ADR-054), with two new columns: `audience`, the gateway's address, and `oauth_client_id`, the client it was issued to.
- **It lives one hour.** A session's GitHub user token, its membership checks and its sign-out apply to it as to any session.
- **The refresh token lives as long as the org's sign-in session** (`session_length_hours`, 8 hours unless the Settings page says 1, 7 or 30 days), counted from the sign-in, not from the last refresh. It is replaced on every use, and so is the access token: a refresh puts a new hash and a new hour on the grant's one `api_tokens` row, so the person's stored GitHub token stays with it. A refresh token used a second time ends the whole grant: the row is revoked and every access and refresh token issued from that sign-in dies with it. A refresh after the person's session ended, or after ADR-054 ended it for membership, is answered `invalid_grant`, and the client signs the person in again.
- **lore-api refuses a token whose audience is the gateway on every route but the exchange below.** A token Claude holds therefore opens nothing at lore-api directly.

### 3. The gateway calls lore-api with a token of its own for the person

- **Token exchange (RFC 8693).** For a bearer that is neither the static token nor a visit's gateway token, the gateway asks lore-api's token endpoint with `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`, the person's token as `subject_token`, and `LORE_GATEWAY_TOKEN` as its own credential. The token endpoint needs no bearer for its other grants, so the exchange checks `LORE_GATEWAY_TOKEN` in its own handler rather than joining `GATEWAY_OWN_ROUTES`. lore-api checks that the subject token is live and that its audience equals `LORE_MCP_PUBLIC_URL`, and answers a lore-api token for the same person that lives 15 minutes and no longer than the subject token. Exchanged tokens are kept, hashed, in a table of their own, `lore.oauth_exchanged`, tied to the grant's row and to the subject's hash: once a refresh replaces the subject or the grant ends, lore-api no longer serves them.
- **The exchange is the gateway's audience check.** A token issued for another address, an expired one, or one of an ended session is refused by lore-api, and the gateway answers `401` with the `WWW-Authenticate` header.
- **The gateway keeps an exchanged token for its life** less one minute, keyed by the SHA-256 of the subject token, at most 1,000 entries, the oldest dropped first. It forwards the exchanged token with `withCallerBearer`, so lore-api serves the call as that person and records them as the actor. A full-mode gateway does not hold such a call to the pairing sign-in of a developer's laptop: the person's own token decides.
- **Agent mode admits no person.** A gateway started with `LORE_MCP_SERVER_MODE=agent` refuses a person's token as it refuses the static one (`specs/visit-gateway-token` FR-046).
- **People reach a gateway of their own.** The agent gateway the agent pods use stays as it is. People connect to a second deployment of the same image, `lore-mcp-people`, started with `LORE_MCP_SERVER_MODE=people`, with its own public ingress on 443 and `LORE_MCP_PUBLIC_URL` set to that address. It is off unless the chart turns it on, and turning it off again leaves everything as before.
- **People mode admits only signed-in people.** It takes no static token and no visit's gateway token, and it never falls back to `LORE_INGEST_TOKEN`: a call without an exchanged token reaches lore-api with no bearer. It offers the shared tools of agent mode and none of a developer's laptop: no `lore_update`, no local spec-trace runners, no pairing `lore_sign_in`/`lore_sign_out`. The plan tools come with their own later story.

### 4. A client registers by Dynamic Client Registration

- **`POST /api/oauth/register` (RFC 7591) takes a client with no credential.** It accepts `token_endpoint_auth_method` `none` only, grant types `authorization_code` and `refresh_token` only, and a `client_name` of at most 100 characters. It answers a `client_id` and stores the client in a new table `lore.oauth_clients`. A client no sign-in has used for 30 days is deleted.
- **Allowed redirect addresses** are fixed in code: `https://claude.ai/api/mcp/auth_callback` exactly, and `http://localhost:<port>/callback` and `http://127.0.0.1:<port>/callback` with any port. A registration naming any other address is refused `400 invalid_redirect_uri`. The authorization request's `redirect_uri` must equal a registered one exactly, except that the port of a loopback address is ignored.
- **Client ID Metadata Documents are not offered yet.** The metadata does not advertise `client_id_metadata_document_supported`, so Claude falls back to registration. See Alternatives.

### 5. Consent, then the GitHub sign-in

- **The authorization endpoint checks before it shows anything**: a known `client_id`, a `redirect_uri` registered for it, `response_type=code`, a `code_challenge` with `code_challenge_method=S256`, and a `resource` equal to `LORE_MCP_PUBLIC_URL`. A bad client or redirect is answered with an error page and never redirected; any other fault is redirected to the client with the OAuth error.
- **lore-api shows one consent page per authorization**, served by lore-api itself: the client's registered name, its redirect address, the Lore install it opens, and that it acts as the person with everything the person may do in the web UI. The page carries a CSRF token, is sent with `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`, and sets one cookie: HttpOnly, SameSite=Lax, `__Host-` and Secure over https, ten minutes long, carrying only the request id. It ties the approval and GitHub's return to the browser that saw the page, so a form another site posts, or a link that skips the page, starts no sign-in.
- **Every authorization asks.** Lore remembers no consent, so there is no consent cookie to steal; a person connects each client once and the refresh token carries them from then on.
- **Approving starts the existing GitHub sign-in** with a state lore-api stores after the approval, single-use, ten minutes long. GitHub returns to the existing `/api/auth/callback`, which hands the signed-in person to `/api/oauth/github-return`; that route redirects to the client's `redirect_uri` with a one-time authorization code and the client's `state` instead of the web UI's redeem code. A person outside the organisation is sent back with `error=access_denied` and no code; so is a declined consent.
- **The authorization code** is single-use, lives one minute, and is bound to the client, the redirect address, the PKCE challenge and the resource.

### 6. Endpoints

| Task | Service | Endpoint | What it does |
| ---- | ------- | -------- | ------------ |
| T002 | gateway | `/mcp` without a valid bearer | `401` with `WWW-Authenticate: Bearer resource_metadata="<gateway origin>/.well-known/oauth-protected-resource/mcp"` |
| T002 | gateway | `GET /.well-known/oauth-protected-resource/mcp` and `GET /.well-known/oauth-protected-resource` | RFC 9728: `resource` = `LORE_MCP_PUBLIC_URL`, `authorization_servers` = [lore-api's issuer], `bearer_methods_supported` = [`header`], `scopes_supported` = [`offline_access`] |
| T003 | lore-api | `GET /.well-known/oauth-authorization-server` | RFC 8414: `issuer`, `authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `response_types_supported` [`code`], `grant_types_supported` [`authorization_code`, `refresh_token`], `code_challenge_methods_supported` [`S256`], `token_endpoint_auth_methods_supported` [`none`], `scopes_supported` [`offline_access`] |
| T003 | lore-api | `POST /api/oauth/register` | RFC 7591 registration, section 4 |
| T004 | lore-api | `GET /api/oauth/authorize` | checks, then the consent page, section 5 |
| T004 | lore-api | `POST /api/oauth/authorize` | the consent answer: approve starts the GitHub sign-in, decline redirects with `access_denied` |
| T004 | lore-api | `GET /api/auth/callback` (exists) | for an OAuth state, hands the signed-in person to `/api/oauth/github-return` |
| T004 | lore-api | `GET /api/oauth/github-return` | returns the authorization code and the client's `state` to the client, or `access_denied` |
| T005 | lore-api | `POST /api/oauth/token` | `authorization_code` with `code_verifier` and `resource`; `refresh_token` with `resource`; form-encoded; answers `access_token`, `token_type` `Bearer`, `expires_in` 3600, `refresh_token` |
| T006 | lore-api | `POST /api/oauth/token`, token exchange | the gateway's own token only, section 3 |
| T006 | gateway | caller check | a third kind of caller, `person`, after the static token and the visit token |
| T009 | gateway | `LORE_MCP_SERVER_MODE=people` | the gateway for people, section 3: signed-in people only, the plan tools and reading |

`/healthz` and `/skills` stay open as today, and any other path answers `404` as today.

### 7. Existing callers keep working

- The static token is checked first and is served on the gateway's own credential, unchanged.
- A visit's gateway token is verified against the floor's keys and forwarded, unchanged. It never reaches the exchange.
- The laptop adapter and its pairing (`lore_sign_in`) are unchanged; the npx path stays the path for developers.
- The web UI's sign-in is unchanged; a web UI session has no audience and keeps every route it has.

## Alternatives Considered

**The gateway is the authorization server.** It would serve every endpoint on one host. It has no database (ADR-032), so it would need one, or it would call lore-api for every step and hold the GitHub client secret besides. Two services would mint sessions for the same people.

**The access token is a JWT lore-api signs, checked by the gateway against lore-api's keys.** The gateway would not call lore-api to check a token. A JWT cannot be ended before it expires, so a person ADR-054 removes keeps the gateway until expiry, and the gateway would still need a separate token to call lore-api.

**The gateway forwards the person's token to lore-api, as it does a visit's.** It is the smallest change. The MCP specification forbids it for this token: lore-api would have to accept a token issued for another audience, and a token taken from the gateway would open lore-api directly.

**Client ID Metadata Documents now.** The 2026-07-28 MCP specification prefers them and marks registration as deprecated. They need lore-api to fetch an address the client names, which is a request to any host on the internet from inside the cluster, with its own limits on address, size and time. Claude still registers where they are not offered. They can be added later beside registration without changing a token.

**Remember consent per person and client.** It saves one click on a second connection. It needs a consent store and a signed cookie, and a connection happens once per client.

**Long-lived access tokens, no refresh.** Simpler for the client, but an access token copied out of a client would live for days, and the session-length setting would not bound it.

## Consequences

- A person connects from Claude Code, Claude Desktop or claude.ai with the gateway's address and GitHub, with nothing installed. Every call is lore-api's as that person, with their GitHub access of ADR-054, and the audit log names them.
- The gateway calls lore-api once per person every 14 minutes to exchange a token, and once per new MCP session at most. No model call is added.
- lore-api gains a public sign-in surface that anyone can reach: registration, authorization and token. Registration is unauthenticated, so it is rate-limited per address and its table is swept.
- For claude.ai and Claude Desktop, the people gateway and lore-api's `/.well-known/oauth-authorization-server` and `/api/oauth/*` must be reachable from the internet on `443` (T009). Claude Code alone works against a laptop.
- An install that changes the gateway's address ends every gateway grant: tokens carry the old address as their audience.
- A person outside the organisation is refused at sign-in, as in the web UI; a person removed later loses the gateway within the five minutes ADR-054 gives.
