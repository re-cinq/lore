# Feature Specification: Local MCP Self-Update

| Field   | Value                 |
| ------- | --------------------- |
| Feature | Local MCP Self-Update |
| Branch  | feat/mcp-self-update  |
| Status  | Shipped               |
| Created | 2026-08-06            |
| Owner   | Platform Engineering  |

The local `lore-context` MCP adapter runs from an installed checkout and can serve stale code long after Lore has moved on. This feature lets the adapter notice when it is behind the build deployed on lore-api and offer, on the user's consent, to rebuild itself through the audited `lore-update.sh` (which never runs dependency install scripts — the re-cinq/lore#1062 supply-chain vector). Amended 2026-11-13 (#4582): the latest build is lore-api's `latest.build` from [`GET /api/versions`](../api-routes/versions/spec.md), no longer git's `origin/main`, which runs ahead of what is deployed.

## Detection

- When the deployed build is ahead of the adapter's, the check offers an update carrying the number of commits between them. ([validated by offers an update with 3 commits when the deployed build is 3 commits ahead of the adapter @6c8ab24e](apps/mcp-server/src/work/update/mcp-update.test.ts#L7), [validated by names the deployed build and the 1 commit the adapter is behind before the updater's output @37a7385a](apps/mcp-server/src/transport/tools/update/update.test.ts#L60))
- The count is known only when the local checkout holds both commits; without it the update is still offered, with no count. ([validated by offers an update with no count when the checkout lacks the deployed commit @a93f3a6b](apps/mcp-server/src/work/update/mcp-update.test.ts#L16))
- When the adapter was built from the deployed build, the check offers nothing. ([validated by offers nothing when the adapter was built from the deployed short sha @70b01bd6](apps/mcp-server/src/work/update/mcp-update.test.ts#L25), [validated by prints only the updater's output when the adapter is the deployed build @d01c57a2](apps/mcp-server/src/transport/tools/update/update.test.ts#L70))
- When the deployed build is an ancestor of the adapter's (a checkout ahead of the deploy), the check offers nothing. ([validated by offers nothing when the adapter is ahead of the deployed build @a2db0ee4](apps/mcp-server/src/work/update/mcp-update.test.ts#L31))
- When lore-api cannot name the deployed build, or the adapter's build is unknown, the check offers nothing. ([validated by offers nothing when lore-api could not name the deployed build @6efcacd5](apps/mcp-server/src/work/update/mcp-update.test.ts#L37))

## Reaching the user

- The rules that tell the agent to offer `lore_update` live in the MCP server's `instructions`, which Claude Code delivers every session. They used to be written to `~/.claude/settings.json` under `systemPromptSuffix`, a key Claude Code does not read, so the offer never reached anyone. ([validated by carries the session rules, the self-update offer among them, in its instructions @d7880104](apps/mcp-server/src/transport/build-mcp-server.test.ts#L37))
- `lore-merge-settings.js` writes no `systemPromptSuffix` and strips the Lore block an older install left there, dropping the key when nothing else remains. ([validated by mergeLoreSettings writes no systemPromptSuffix and strips the Lore block an older install left @1e18bf76](scripts/lore-merge-settings.test.mjs#L99), [validated by mergeLoreSettings drops a systemPromptSuffix that held only the Lore block @5df4e67f](scripts/lore-merge-settings.test.mjs#L108))
- The SessionStart hook no longer pulls the checkout (a pull without a rebuild hid the gap) and replaces an older install's pulling hook; it runs `lore-version-check.mjs` instead. ([validated by mergeLoreSettings replaces the pulling sync hook with one that checks the deployed version @e659c529](scripts/lore-merge-settings.test.mjs#L86))
- `lore-version-check.mjs` prints `[lore] Your Lore MCP is behind the deployed version (<built> → <latest>). Ask Claude to run lore_update.` when the adapter is behind or its relation to the deployed build is unknown, and nothing otherwise. ([validated by behindLine names the built and latest builds when the adapter is behind @65260161](scripts/lore-version-check.test.mjs#L8), [validated by behindLine treats an unknown relation as behind @d89072c3](scripts/lore-version-check.test.mjs#L15), [validated by behindLine prints nothing for an adapter built from the latest short sha @76a52d0d](scripts/lore-version-check.test.mjs#L19), [validated by behindLine prints nothing for an adapter ahead of the deployed build @5e09972c](scripts/lore-version-check.test.mjs#L23), [validated by behindLine prints nothing without a built or latest build @507047dd](scripts/lore-version-check.test.mjs#L27))

## Rebuilding

- `lore-update.sh` builds the SDK, then shared, server-core and the adapter: shared reads its types from the SDK's built output. ([validated by builds the sdk before shared @8dde70b1](scripts/lore-update.test.mjs#L131))
- It builds when a source file of any of the four is newer than that package's built output. ([validated by builds when a libs/sdk/src file is newer than libs/sdk/dist/index.js @938dff12](scripts/lore-update.test.mjs#L139))
- It builds when `~/.lore/mcp-build-head` is missing or holds another commit than the checkout's HEAD, so a build that failed is run again. ([`lore-update.test.mjs@b20e7f70`](scripts/lore-update.test.mjs#L153))
- A build that fails exits 1 and leaves `~/.lore/mcp-build-head` as it was. ([validated by exits 1 and keeps the marker when the build fails @d7ade098](scripts/lore-update.test.mjs#L165))
- With the marker at HEAD and every built output fresh, it builds nothing. ([validated by builds nothing when the marker holds HEAD and every dist is fresh @04e81dd8](scripts/lore-update.test.mjs#L180))

- `install.sh`, `lore-update.sh` and the fix `lore-doctor.sh` prints each build every workspace the adapter imports, after the ones it imports; a workspace left out is reported by name with the workspace that imports it. ([`adapter-build-chain.test.mjs@8fc51af2`](scripts/ci/adapter-build-chain.test.mjs#L84), [validated by names @re-cinq/lore-sdk as never built when the chain is shared, mcp @523f0203](scripts/ci/adapter-build-chain.test.mjs#L33), [validated by names @re-cinq/lore-sdk as built too late when the chain is shared, sdk, mcp @12a9b3dd](scripts/ci/adapter-build-chain.test.mjs#L43))
- When the updater fails, `lore_update` answers its output and says the update failed, with no request to restart. ([validated by says the update failed and asks for no restart when the updater exits 1 after printing build failed @6b4e0578](apps/mcp-server/src/transport/tools/update/update.test.ts#L82))

## Background

The adapter's build is the sha in `~/.lore/mcp-build-head` (else the checkout's HEAD); the latest is `latest.build` from `GET /api/versions`, a short sha. Once per session the adapter asks lore-api for the deployed build, and when behind prefixes a `lore_mcp_update_available` banner onto the `lore_assemble_context` result. The instructions have the agent offer the `lore_update` tool, which runs the audited updater only on consent; the updater pulls `origin/main`, so after an update the adapter is at or ahead of the deployed build. Because a process cannot hot-swap its own code, the rebuild applies on the next Claude Code restart.
