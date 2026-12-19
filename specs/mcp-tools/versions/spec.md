# Feature Specification: `lore_versions` MCP tool

| Field   | Value                    |
|---------|--------------------------|
| Feature | `lore_versions` MCP tool |
| Status  | Shipped                  |
| Created | 2026-11-13               |
| Owner   | Platform Engineering     |
| Tool    | `lore_versions`          |
| Module  | versions                 |
| Scope   | shared                   |

`lore_versions` prints which build of every Lore part runs, read from [`GET /api/versions`](../../api-routes/versions/spec.md), as a short list; on a laptop it also names this adapter's build. Issue #4581.

## Interface

Registered via `server.tool` in `apps/mcp-server/src/transport/tools/versions/versions.ts`, among the shared tools, so agent pods reach it on the gateway too. ([validated by registers lore_versions @77f216d0](apps/mcp-server/src/transport/tools/versions/index.test.ts#L6), [validated by serves lore_versions on the gateway too @1ee1e778](apps/mcp-server/src/transport/build-mcp-server.test.ts#L45))

The tool is named `lore_versions` and takes no input. ([validated by registers lore_versions @77f216d0](apps/mcp-server/src/transport/tools/versions/index.test.ts#L6))

## Behavior

The tool proxies `GET /api/versions` and prints the answer, one part per line, headed by the latest build. ([validated by proxies GET /api/versions and prints the list @28e9eee8](apps/mcp-server/src/transport/tools/versions/versions.test.ts#L132))

Each service line names its build, its start and its bundled packages, the floor line its build and schema, then one line per live cluster with the floor agent's build and the AI subsystem's version and CLI pins; then the database migrations, the pipelines and agent definitions on the floor (naming any shipped pipeline the floor lacks) and the agent image, while a part that failed prints `error: <its error>`. ([validated by prints each part on its own line, an error where a part failed @9a7d01d4](apps/mcp-server/src/transport/tools/versions/versions.test.ts#L65), [validated by prints a cluster with no subsystem and errors for the floor's other parts @e628d94c](apps/mcp-server/src/transport/tools/versions/versions.test.ts#L104))

- When the adapter carries a baked build commit, a last line prints `- this adapter: <version> (<7-char commit>)` when a baked version is present or `- this adapter: <7-char commit>` when only the commit is given, and omits the line when nothing was baked. ([validated by prints each part on its own line, an error where a part failed @9a7d01d4](apps/mcp-server/src/transport/tools/versions/versions.test.ts#L65), [validated by adds this adapter's build and that it matches the latest @c433b7f1](apps/mcp-server/src/transport/tools/versions/versions.test.ts#L82), [validated by names release 2.5.0 before the commit for a bundled adapter @246a53af](apps/mcp-server/src/transport/tools/versions/versions.test.ts#L92), [validated by answers the baked commit feed123 @84685d02](apps/mcp-server/src/work/versions/versions-api.test.ts#L31), [validated by answers null for no bundle @2c60fb57](apps/mcp-server/src/work/versions/versions-api.test.ts#L37))

An unconfigured API, a denied token and an unreachable API answer the shared refusal texts. ([validated by reports a missing API configuration @fe59fc7c](apps/mcp-server/src/transport/tools/versions/versions.test.ts#L146))

## Out of Scope

- Updating the adapter: [`npx-install`](../../npx-install/spec.md) refreshes npx installs at session start.
