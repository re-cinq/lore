# Feature Specification: Local MCP Self-Update

| Field   | Value                 |
| ------- | --------------------- |
| Feature | Local MCP Self-Update |
| Branch  | feat/mcp-self-update  |
| Status  | Retired               |
| Created | 2026-08-06            |
| Owner   | Platform Engineering  |

Superseded by [specs/npx-install](../npx-install/spec.md): the adapter now starts from the published package, so nothing updates a checkout.

The local `lore-context` MCP adapter runs from an installed checkout and can serve stale code long after Lore has moved on. This feature lets the adapter notice when it is behind the build deployed on lore-api and offer, on the user's consent, to rebuild itself through the audited `lore-update.sh` (which never runs dependency install scripts — the re-cinq/lore#1062 supply-chain vector). Amended 2026-11-13 (#4582): the latest build is lore-api's `latest.build` from [`GET /api/versions`](../api-routes/versions/spec.md), no longer git's `origin/main`, which runs ahead of what is deployed.

> **Retired 2026-12-18.** `lore_update`, `scripts/lore-update.sh`, and the `~/.lore/mcp-build-head` marker are removed (`specs/npx-install` FR-023); npx installs refresh themselves at session start. What follows is the record of what the feature did.

## Detection

- When the deployed build is ahead of the adapter's, the check offers an update carrying the number of commits between them.
- The count is known only when the local checkout holds both commits; without it the update is still offered, with no count.
- When the adapter was built from the deployed build, the check offers nothing.
- When the deployed build is an ancestor of the adapter's (a checkout ahead of the deploy), the check offers nothing.
- When lore-api cannot name the deployed build, or the adapter's build is unknown, the check offers nothing.

## Reaching the user

- The rules that tell the agent to offer `lore_update` live in the MCP server's `instructions`, which Claude Code delivers every session. They used to be written to `~/.claude/settings.json` under `systemPromptSuffix`, a key Claude Code does not read, so the offer never reached anyone. ([validated by carries the session rules in its instructions, with no self-update offer @dd55cc09](apps/mcp-server/src/transport/build-mcp-server.test.ts#L37))
- `lore-merge-settings.js` writes no `systemPromptSuffix` and strips the Lore block an older install left there, dropping the key when nothing else remains. ([validated by mergeLoreSettings writes no systemPromptSuffix and strips the Lore block an older install left @1e18bf76](scripts/lore-merge-settings.test.mjs#L99), [validated by mergeLoreSettings drops a systemPromptSuffix that held only the Lore block @5df4e67f](scripts/lore-merge-settings.test.mjs#L108))
- The SessionStart hook no longer pulls the checkout (a pull without a rebuild hid the gap) and replaces an older install's pulling hook; it runs `lore-version-check.mjs` instead. ([validated by mergeLoreSettings replaces the pulling sync hook with one that checks the deployed version @e659c529](scripts/lore-merge-settings.test.mjs#L86))
- `lore-version-check.mjs` prints `[lore] Your Lore MCP is behind the deployed version (<built> → <latest>). Ask Claude to run lore_update.` when the adapter is behind or its relation to the deployed build is unknown, and nothing otherwise.

## Rebuilding

- `lore-update.sh` builds the SDK, then shared, server-core and the adapter: shared reads its types from the SDK's built output.
- It builds when a source file of any of the four is newer than that package's built output.
- It builds when `~/.lore/mcp-build-head` is missing or holds another commit than the checkout's HEAD, so a build that failed is run again.
- A build that fails exits 1 and leaves `~/.lore/mcp-build-head` as it was.
- With the marker at HEAD and every built output fresh, it builds nothing.

- _(Amended 2026-12-19, #3974.)_ `scripts/install.sh` delegates to `npx -y @re-cinq/lore-mcp@latest setup` against the published package, `scripts/install.sh` and `scripts/lore-doctor.sh` run no workspace build chain, and `lore-update.sh` is removed; `scriptChain`, `workspaceManifests` and `chainProblems` in `scripts/ci/adapter-build-chain.mjs` parse `npm run build -w …` lines and workspace manifests to report any imported workspace that is omitted or built after the workspace that imports it. ([validated by install.sh runs npx -y @re-cinq/lore-mcp@latest setup with forwarded arguments and skips clone, build, and registration @3e0006be](../../scripts/install-npx-shim.acceptance.test.mjs#L100), [validated by answers the MCP initialize as @re-cinq/lore-mcp 0.0.0-dev @0302cebc](../../apps/mcp-server/src/npx-smoke.test.ts#L201), [validated by removes tools/update, work/update, and scripts/lore-update.sh from the repository @69b4f4ce](../../apps/mcp-server/src/transport/remove-lore-update.acceptance.test.ts#L115), [validated by install.sh and lore-doctor.sh run no workspace build chain, and lore-update.sh is absent @7a9b2d22](../../scripts/ci/adapter-build-chain.test.mjs#L79), [validated by workspaceManifests reads repository workspace dependencies and chainProblems validates build order against them @77b98a87](../../scripts/ci/adapter-build-chain.test.mjs#L85), [validated by reads the chain a b from a script's npm run build -w a -w b line @3bc2faeb](../../scripts/ci/adapter-build-chain.test.mjs#L68), [validated by accepts the chain sdk, shared, mcp for an adapter that needs shared, which needs the sdk @9be6f000](../../scripts/ci/adapter-build-chain.test.mjs#L23), [validated by names @re-cinq/lore-sdk as never built when the chain is shared, mcp @523f0203](../../scripts/ci/adapter-build-chain.test.mjs#L33), [validated by names @re-cinq/lore-sdk as built too late when the chain is shared, sdk, mcp @12a9b3dd](../../scripts/ci/adapter-build-chain.test.mjs#L43))
- When the updater fails, `lore_update` answers its output and says the update failed, with no request to restart.

## Background

The adapter's build is the sha in `~/.lore/mcp-build-head` (else the checkout's HEAD); the latest is `latest.build` from `GET /api/versions`, a short sha. Once per session the adapter asks lore-api for the deployed build, and when behind prefixes a `lore_mcp_update_available` banner onto the `lore_assemble_context` result. The instructions have the agent offer the `lore_update` tool, which runs the audited updater only on consent; the updater pulls `origin/main`, so after an update the adapter is at or ahead of the deployed build. Because a process cannot hot-swap its own code, the rebuild applies on the next Claude Code restart.
