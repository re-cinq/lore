# Feature Specification: The gateway token of an agent's visit

| Field     | Value |
| --------- | ----- |
| Feature   | The gateway token of an agent's visit |
| Branch    | spec/visit-gateway-token |
| Status    | In Progress |
| Created   | 2026-11-25 |
| Owner     | Platform Engineering |
| Builds on | [ADR-054](../../adrs/ADR-054-github-decides-who-can-open-a-repository.md), [`specs/machine-callers-own-credentials/spec.md`](../machine-callers-own-credentials/spec.md) |

An agent pod calls Lore's MCP gateway with a token the floor signed for that one visit. This spec states that token's encoding, how the floor's key reaches Lore and is rotated, and what happens when a visit ends or runs long. [`specs/machine-callers-own-credentials/spec.md`](../machine-callers-own-credentials/spec.md) states what the token may do (FR-084 to FR-089, FR-161, FR-162, FR-192 to FR-194) and defers these three points to this spec. It also states what the floor sends with a git credential request, which the same spec's FR-081 to FR-219 need and do not state.

## Problem Statement

Every agent pod sends the MCP gateway one static header from the cluster's `agent-secrets`, the key `lore-mcp-auth`. The header is the same for every run of every repository, has no expiry, and on the internal cluster its value is the shared admin token. An agent that prints it, or a prompt injection that reads it, holds every repository's context for as long as nobody rotates it.

The floor already gives each visit a token of its own, an HMAC over the visit id and its expiry (`apps/api/src/visit-token.ts` in re-cinq/floor). Lore cannot use that one: whoever can verify an HMAC can also sign it, so the gateway and lore-api would each hold a key that mints tokens for any visit, and the token says nothing of the run, the repository or the scopes.

The floor asks lore-api for a GitHub credential with `{ repoUrl, access }` and nothing else. lore-api cannot tell which run is asking, so it cannot ask GitHub about the person who started it, refuse a run that has ended, or record which run a token was minted for.

## User Scenarios

### User Story 1 - A token read from one pod opens one repository until the visit ends (Priority: P1)

A token copied out of an agent pod works for that visit's repository, for the scopes that visit was given, and stops working when the visit ends.

**Independent Test**: take the token of a finished visit, and the token of a running visit of another repository, and call the gateway with each.

### User Story 2 - The floor's key is changed without stopping runs (Priority: P2)

An operator replaces the floor's signing key. Visits that started under the old key finish; new visits are signed with the new one; no Lore service is restarted.

**Independent Test**: rotate the key while a visit runs and call the gateway with that visit's token before and after.

### User Story 3 - lore-api knows which run asks for a GitHub credential (Priority: P1)

Each credential request names its run and visit, so lore-api can apply the rules of the run's starter and refuse a run that is over.

**Independent Test**: ask for a credential with no run id, and with the run id of a finished run.

## Requirements

### The token

- **FR-001**: The gateway token is a JSON Web Token in compact form, signed with Ed25519 (`alg: EdDSA`).
- **FR-002**: Its header carries `kid`, the RFC 7638 thumbprint of the key that signed it.
- **FR-003**: Its `iss` claim is the floor's base URL as Lore is configured to reach it (`FLOOR_API_URL`).
- **FR-004**: Its `aud` claim is the audience the agent definition names for that MCP server; Lore's is `lore`.
- **FR-005**: Its `sub` claim is the visit's id.
- **FR-006**: Its `run` claim is the id of the visit's run.
- **FR-007**: Its `repo` claim is the run's repository as `host/owner/name`, in lower case.
- **FR-008**: Its `scope` claim is the scopes the agent definition gives that MCP server, as one string with single spaces between them.
- **FR-009**: Its `exp` claim is the visit's deadline, in seconds.
- **FR-010**: Its `iat` claim is the time the floor signed it, in seconds.
- **FR-011**: The token carries no other claim, and none that names a person.

### The floor signs it

- **FR-012**: The floor signs a gateway token for a visit only for an MCP server whose entry in the agent definition asks for one (`visit_token: { audience, scopes }`).
- **FR-013**: An MCP server entry that carries both `visit_token` and `headers_secret` is refused when the definition is saved ([validated by keeps visit_token on an MCP server and refuses it beside headers_secret @1a6a2b57](apps/lore-api/src/work/agents/agents-schema.test.ts#L243), [validated by saves visit_token on POST and PUT repo agent definitions when headers_secret is absent @dcd0683c](apps/lore-api/src/transport/routes/agent-definitions/visit-token-validation.acceptance.test.ts#L231), [validated by rejects with 400 invalid_agent and writes nothing when repo POST or PUT sets both visit_token and headers_secret @62de0c7f](apps/lore-api/src/transport/routes/agent-definitions/visit-token-validation.acceptance.test.ts#L278), [validated by accepts visit_token alone and rejects visit_token with headers_secret on PUT /api/agent-definitions/{name} @9546ccad](apps/lore-api/src/transport/routes/agent-definitions/visit-token-validation.acceptance.test.ts#L316), [validated by rejects a malformed visit_token with 400 invalid_agent on every save route and writes nothing @3dc8c500](apps/lore-api/src/transport/routes/agent-definitions/visit-token-validation.acceptance.test.ts#L358), [validated by preserves visit_token when loading an MCP server into a draft and converting it back for save @5cc6999a](apps/web-ui/src/lib/mcp-servers-form.acceptance.test.ts#L5)).
- **FR-014**: The floor hands the token to the pod as that server's `Authorization: Bearer` header, in the Secret that already holds the visit's own token, and in no other place.
- **FR-015**: The floor signs with a private key it reads from its environment (`FLOOR_GATEWAY_SIGNING_KEY`, PKCS 8 PEM), and starts without one only when no agent definition asks for a gateway token.
- **FR-016**: A visit whose agent definition asks for a gateway token on a floor that holds no signing key fails before its pod starts, naming the missing key ([validated by the internal cluster gives the floor its gateway signing key from Secret Manager @05b37f61](libs/shared/src/domain/infra-contract/security-posture.test.ts#L263)).
- **FR-017**: The floor's own routes do not accept a gateway token.

### Lore reads the floor's public key

- **FR-018**: The floor serves its public keys as a JSON Web Key Set at `GET /.well-known/jwks.json`, without authentication.
- **FR-019**: The key set holds the key the floor signs with and every key named in `FLOOR_GATEWAY_RETIRED_KEYS`, and no private part of any of them.
- **FR-020**: The MCP gateway and lore-api read the key set from `FLOOR_API_URL` and keep it for five minutes ([validated by fetches the key set from FLOOR_API_URL/.well-known/jwks.json and keeps it for five minutes before refreshing @b493b54b](libs/shared/src/transport/http/gateway-jwks.acceptance.test.ts#L30), [validated by normalizes a trailing slash, refuses redirects and shares one concurrent fetch @442711c4](libs/shared/src/transport/http/gateway-jwks.test.ts#L25), [validated by never answers one floor's lookup with the key set held for another @fcab28bd](libs/shared/src/transport/http/gateway-jwks.test.ts#L52)).
- **FR-021**: A token whose `kid` is not in the kept set makes the service read the key set again, once a minute at most, before it refuses the token ([validated by refetches on an unknown kid at most once per minute before refusing @f534fb93](libs/shared/src/transport/http/gateway-jwks.acceptance.test.ts#L69), [validated by refuses a token with no kid even when the key set holds a key without one @46100538](libs/shared/src/transport/http/gateway-jwks.test.ts#L44), [validated by refuses a kid that is not a non-empty string even when the key set holds a key with that id @8102c6ec](libs/shared/src/transport/http/gateway-jwks.test.ts#L113)).
- **FR-022**: While the floor cannot be reached, a service goes on verifying with the set it holds for one hour at most, and after that refuses every gateway token ([validated by keeps verifying with the held key set for up to one hour while the floor is unreachable and then fails with keys_unavailable @1b83fda1](libs/shared/src/transport/http/gateway-jwks.acceptance.test.ts#L100), [validated by refuses with keys_unavailable on an invalid key set when nothing is held @f9686999](libs/shared/src/transport/http/gateway-jwks.test.ts#L36), [validated by refuses with keys_unavailable when the floor does not answer before the deadline @5911926d](libs/shared/src/transport/http/gateway-jwks.test.ts#L74), [validated by refuses with keys_unavailable when the floor answers 200 with a body that is not JSON @928e1e2c](libs/shared/src/transport/http/gateway-jwks.test.ts#L82), [validated by keeps the held key set when a refresh answers something that is not a key set @12da1403](libs/shared/src/transport/http/gateway-jwks.test.ts#L91), [validated by refuses with keys_unavailable on every lookup while the floor answers a key set whose entries are not keys @74613f06](libs/shared/src/transport/http/gateway-jwks.test.ts#L124)).
- **FR-023**: Neither the MCP gateway nor lore-api holds a key that can sign a gateway token ([validated by wires FLOOR_API_URL into lore-mcp-gateway with no gateway signing key on lore-mcp-gateway or lore-api @2cd8183a](libs/shared/src/domain/infra-contract/gateway-token-posture.acceptance.test.ts#L25)).

### Rotation

- **FR-024**: To rotate, the operator sets a new `FLOOR_GATEWAY_SIGNING_KEY` and adds the old key's public part to `FLOOR_GATEWAY_RETIRED_KEYS`; tokens signed with the old key verify until they expire.
- **FR-025**: A key is removed from `FLOOR_GATEWAY_RETIRED_KEYS` no sooner than the longest visit deadline after it stopped signing; the floor's chart documents that time.
- **FR-026**: A key removed from the key set stops verifying within six minutes on every Lore service, with no restart ([validated by drops a removed key from verification within six minutes without restarting @23fe3873](libs/shared/src/transport/http/gateway-jwks.acceptance.test.ts#L148)).

### Verification

- **FR-027**: The MCP gateway and lore-api accept a gateway token only when its signature verifies with a key of the floor's key set, and refuse any `alg` other than `EdDSA` ([validated by accepts a compact EdDSA JWT signed by a floor key and refuses non-EdDSA algorithms, bad signatures, and unknown kids with signature @f4c5ba1f](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L66), [validated by refuses a token whose alg is not EdDSA with signature @cd2b494f](libs/shared/src/transport/http/gateway-token.test.ts#L10), [validated by refuses a validly signed token with a fourth segment appended with signature @8088fe9c](libs/shared/src/transport/http/gateway-token.test.ts#L32), [validated by refuses a valid token with signature when the floor's key of that kid is unusable @e1df9bc6](libs/shared/src/transport/http/gateway-token.test.ts#L88)).
- **FR-028**: They refuse a token whose `iss` is not their `FLOOR_API_URL` ([validated by refuses a token whose iss is not FLOOR_API_URL with issuer and whose aud is not lore with audience @f5c2afa0](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L127)).
- **FR-029**: They refuse a token whose `aud` is not `lore` ([validated by refuses a token whose iss is not FLOOR_API_URL with issuer and whose aud is not lore with audience @f5c2afa0](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L127)).
- **FR-030**: They refuse a token whose `exp` has passed, allowing 30 seconds for clock difference and no more ([validated by refuses an expired token beyond 30 seconds of clock skew with expired while accepting within 30 seconds @ed3811d2](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L176)).
- **FR-031**: They refuse a token that lacks `sub`, `run`, `repo`, `scope` or `exp` ([validated by refuses a token lacking sub, run, repo, scope, or exp or carrying an empty scope with claims @03f49b7d](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L217), [validated by refuses a validly signed token lacking required claims with claims @a176f922](libs/shared/src/transport/http/gateway-token.test.ts#L21), [validated by refuses a validly signed token whose required claims have the wrong type with claims @302edb50](libs/shared/src/transport/http/gateway-token.test.ts#L41)).
- **FR-032**: lore-api refuses a token whose `repo` is not the repository lore-api recorded for the run named in `run` (FR-160 of the machine-callers spec) ([validated by refuses a gateway token with 401 claims when claims.repo does not match the lowercase host/owner/name recorded for claims.run @0df8929e](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L103), [validated by resolves a run recorded only in lore.run_starts to its repository's full name @74df2b58](apps/lore-api/src/work/auth/run-repo-starts.test.ts#L5), [validated by joins lore.repos on the run start's repository id cast to text, because the two columns differ in type @7413baa4](apps/lore-api/src/work/auth/run-repo-starts.test.ts#L20), [validated by refuses a gateway token and writes nothing when the lookup of its run's repository errors @0804c27b](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L523)).
- **FR-033**: A refused token is answered `401` with one reason from a fixed list (`signature`, `issuer`, `audience`, `expired`, `claims`, `visit_ended`, `keys_unavailable`) ([validated by refuses invalid, mismatched, expired, or ended-visit gateway tokens with 401 and a fixed reason without logging the token @b86bedd6](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L60), [validated by refuses a bearer shaped like an EdDSA token whose claims and signature are not decodable with 401 and a fixed reason @0c476e8f](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L704), [validated by verifies EdDSA gateway tokens in agent mode against FLOOR_API_URL without querying the floor for visit state, refusing failures with 401 and the fixed reason @4b45ed5b](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L112), [validated by refuses a caller with no bearer or a malformed one in agent mode with 401, before any lore-api call @617e0626](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L213), [validated by refuses a tool call on an open session whose bearer is missing, forged or expired, and writes nothing to lore-api @e696c309](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L240), [validated by refuses a bearer that is neither the static token nor a gateway token with 401 and the verifier's reason @fe5b5b99](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L335)).
- **FR-052**: The check of the token itself gives a refused token one of the reasons `signature`, `issuer`, `audience`, `expired`, `claims` or `keys_unavailable` (`visit_ended` is given by the visit check of FR-034), counts a key set that does not answer within the caller's deadline as `keys_unavailable`, and never logs the token itself ([validated by returns keys_unavailable when JWKS is unavailable and never exposes the raw token in refusal results or logs @4047f9a0](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L264), [validated by refuses a valid token with keys_unavailable when the key set is not JSON, has no keys or the fetch rejects @1b51b1ec](libs/shared/src/transport/http/gateway-token.test.ts#L64), [validated by returns keys_unavailable when the key set does not answer within deadlineMs @074b0edc](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L323)).

### When the visit ends

- **FR-034**: lore-api asks the floor for the state of the visit named in `sub` and refuses the token once the floor reports the visit done, cancelled or unknown ([validated by asks the floor for the visit in sub and refuses done, cancelled, or unknown visits with visit_ended @a18ceae1](apps/lore-api/src/work/floor/gateway-visit-state.acceptance.test.ts#L27), [validated by refuses with visit_ended when the floor answers with a different visit than the one asked for @846142a3](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L52), [validated by refuses with visit_ended a visit id that climbs out of /station-runs onto another open visit @363dc54c](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L60), [validated by refuses with visit_ended when the floor answers 200 with something that is not a visit @2cc802cd](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L83), [validated by refuses with visit_ended a visit that has reported but whose finishedAt is not stamped yet @7060ef7b](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L91), [validated by refuses with visit_ended when the floor answers the visit id without saying whether it finished @d2180b84](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L102), [validated by refuses with visit_ended a token whose sub names no visit, even on a floor that answers any path with an open visit @df8afe9c](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L110), [validated by refuses with visit_ended a sub of only spaces, even on a floor that answers any path with an open visit @5b3c833d](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L120), [validated by refuses with visit_ended a sub that is not a string instead of throwing @9edc8966](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L133)).
- **FR-035**: lore-api keeps a visit's answer of "open" for 30 seconds at most, so a token is refused within 30 seconds of its visit ending ([validated by caches an open visit answer per visitId for at most 30 seconds before refusing a finished visit @69537145](apps/lore-api/src/work/floor/gateway-visit-state.acceptance.test.ts#L83), [validated by asks the floor again at exactly 30 seconds, not before @abe25051](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L18), [validated by refuses with visit_ended on one floor a visit another floor client answered open @bac8bd1e](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L152)).
- **FR-036**: When the floor cannot be reached for that read, lore-api refuses the token ([validated by refuses immediately with visit_ended when the floor is unreachable, errors, or times out, without trusting stale open state @d616eafe](apps/lore-api/src/work/floor/gateway-visit-state.acceptance.test.ts#L140), [validated by refuses with visit_ended when no floor is given and the deployment has none configured @da30ba57](apps/lore-api/src/work/floor/gateway-visit-state.test.ts#L169)).
- **FR-037**: The MCP gateway does not ask the floor about the visit; it forwards the token, and lore-api's refusal is the gateway's answer ([validated by verifies EdDSA gateway tokens in agent mode against FLOOR_API_URL without querying the floor for visit state, refusing failures with 401 and the fixed reason @4b45ed5b](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L112), [validated by forwards the caller's gateway token per request to lore-api across tool paths and returns lore-api's refusal to the caller @c66e4c74](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L167), [validated by forwards the bearer of the request, not the one that opened the session, when a caller reuses another's session id @411f9240](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L267), [validated by accepts a gateway token beside a configured static token and forwards it to lore-api @7fb00085](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L299), [validated by keeps each request's bearer apart across awaits @6d125bd9](libs/shared/src/transport/http/caller-bearer.test.ts#L5)).

### A long visit

- **FR-038**: A gateway token is not renewed: its `exp` is the visit's deadline, and the floor ends a visit at its deadline.
- **FR-039**: A visit the floor reopens or runs again gets a new token; the earlier visit's token is not accepted for it.
- **FR-040**: The floor signs no gateway token whose `exp` is more than 24 hours after its `iat`.

### Scopes

- **FR-041**: The scopes Lore knows on a gateway token are `context:read` and `context:write` ([validated by recognizes only context:read and context:write on a gateway token and ignores extra scopes such as admin or write @f762952b](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L192), [validated by reaches only the context, memory and graph routes @b86ce8fa](apps/lore-api/src/transport/http/gateway-principal.test.ts#L12)).
- **FR-042**: lore-api ignores any other scope on a gateway token, so a definition that asks for more gets no more ([validated by recognizes only context:read and context:write on a gateway token and ignores extra scopes such as admin or write @f762952b](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L192), [validated by keeps context:read and context:write and drops every other scope word @01ed4abc](apps/lore-api/src/transport/http/gateway-principal.test.ts#L5)).
- **FR-043**: A token with an empty `scope` is refused ([validated by refuses a token lacking sub, run, repo, scope, or exp or carrying an empty scope with claims @03f49b7d](libs/shared/src/transport/http/gateway-token.acceptance.test.ts#L217)).

### The move from the static header

- **FR-044**: The first release that accepts gateway tokens still accepts the `lore-mcp-auth` header, and records each use of it with the calling pod's run when it names one ([validated by accepts the static lore-mcp-auth token in agent mode beside gateway tokens without reading the floor's key set @d420acff](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L288), [validated by serves a static-token caller on the gateway's own credential, never forwarding the static token to lore-api @e502d7ca](apps/mcp-server/src/transport/http-transport.acceptance.test.ts#L318), [validated by records each static-token request in agent mode to stdout and lore_mcp_static_auth_uses_total with named or none run id, without leaking invalid header values or the static token @13dd42c8](apps/mcp-server/src/transport/static-auth-use.acceptance.test.ts#L109), [validated by records only static-token requests and writes nothing to stdout or lore_mcp_static_auth_uses_total for gateway-token requests or 401 refusals @78d8df72](apps/mcp-server/src/transport/static-auth-use.acceptance.test.ts#L152), [validated by serves static-token requests with the same answer when stdout recording throws @186cf0c4](apps/mcp-server/src/transport/static-auth-use.acceptance.test.ts#L190), [validated by names the run only when X-Lore-Run-Id is a UUID @39e2564c](apps/mcp-server/src/transport/static-auth-use.test.ts#L7), [validated by accepts an uppercase UUID as a named run @4159d54f](apps/mcp-server/src/transport/static-auth-use.test.ts#L16), [validated by answers none for a UUID with text before or after it @e54611e1](apps/mcp-server/src/transport/static-auth-use.record.test.ts#L12), [validated by does not throw and still writes the log line @9810540d](apps/mcp-server/src/transport/static-auth-use.record.test.ts#L27)).
- **FR-045**: Lore's shipped agent definitions ask for a gateway token and name no `headers_secret` for the `lore` server from that release on.
- **FR-046**: The release after it refuses the `lore-mcp-auth` header, and the install chart no longer writes that key into `agent-secrets`.

### What the floor sends with a git credential request

- **FR-047**: The floor's request to its git credential provider carries `runId` and `visitId` beside `repoUrl` and `access`.
- **FR-048**: `POST /api/floor/git-credential` refuses a request without `runId` or `visitId` with `400`.
- **FR-049**: The first release that reads the two fields accepts a request without them from a floor older than the one that sends them, and records it; the release after refuses it (FR-048).
- **FR-050**: The floor's request carries `start`, how the run was started as the floor knows it: `schedule` with the schedule's name for a run one of the floor's schedules started, `service` for any other.
- **FR-051**: lore-api takes a run's starter from its own record of the run it started; it reads `start` only to recognise a run the floor's schedule started, which lore-api has no record of.

## Success Criteria

- **SC-001**: The token of a finished visit is refused by the gateway and by lore-api within 30 seconds of the visit ending.
- **SC-002**: The token of a running visit of one repository reads no context of another repository ([validated by allows a running visit token to read and write context for its own repository and refuses another repository or omitted repository with 403 @d1003726](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L335), [validated by refuses a gateway token for one repository the lore search passages of another repository in the same corpus (SC-002) @238741c1](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L488), [validated by refuses a gateway token deleting or listing memory of another repository with 403 and writes nothing @809fbe1c](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L570), [validated by refuses a gateway token reading or deleting by key a memory another repository's agent wrote, even when the request names its own repository (SC-002) @e5a453fc](apps/lore-api/src/transport/http/gateway-token-auth.acceptance.test.ts#L633)).
- **SC-003**: A search of the MCP gateway's and lore-api's configuration and code finds no private key and no shared secret that signs a gateway token ([validated by wires FLOOR_API_URL into lore-mcp-gateway with no gateway signing key on lore-mcp-gateway or lore-api @2cd8183a](libs/shared/src/domain/infra-contract/gateway-token-posture.acceptance.test.ts#L25)).
- **SC-004**: The floor's signing key is rotated during a run, and that run and the next both finish with their context calls answered.
- **SC-005**: After the second release, no agent pod holds a credential for Lore that outlives its visit.

## Assumptions

- A visit's deadline is at most a few hours; the longest shipped agent timeout is 60 minutes. The 24-hour ceiling of FR-040 was confirmed by the owner on 2026-11-25.
- The floor and Lore's services run in one cluster, so the key set is read over the cluster's network, the same path as every `FLOOR_API_URL` call today. An install that puts the floor elsewhere reads it over TLS.
- The floor keeps its HMAC visit token for its own routes. This spec adds a second token beside it and changes nothing about the first.
- lore-api records a run's starter when Lore starts the run (FR-080, FR-215 of the machine-callers spec). The floor is not asked to store who started a run.
- The numbers in FR-020, FR-021, FR-022, FR-030 and FR-035 were confirmed by the owner on 2026-11-25.
- Two choices were settled with the owner on 2026-11-25: lore-api refuses a token when it cannot ask the floor about the visit (FR-036), accepting that an agent's context calls fail while the floor is down; and the agent definition names the scopes while lore-api caps them (FR-008, FR-042), so a later read-only agent can ask for `context:read` alone.
