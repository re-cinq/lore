---
adr_number: 30
title: "AgentDefinition as a declarative recipe; the AgentTool seam; image/compute belong to the Station"
status: in progress
date: 2026-06-18
domains: [agent, pipeline, security, web-ui, governance]
---

# ADR-030: AgentDefinition as a recipe, the AgentTool seam, and the Station boundary

This ADR redefines the AgentDefinition as a self-describing declarative recipe behind a tool-agnostic AgentTool seam with runner-owned output fan-out and gated privileged fields, and settles execution image and compute onto the Station rather than the definition.

> **Storage decision superseded by [ADR-031](./ADR-031-agent-station-crds.md).** The recipe is now a
> Kubernetes Custom Resource — the **source of truth**, edited via the web UI which applies the YAML
> to the cluster — **not** a `lore.agent_definitions` JSONB row. ADR-030's recipe *schema*, the
> **AgentTool seam**, the output fan-out, and the security gating are **retained**: they become the
> CRD `openAPIV3Schema` and runtime contract, generated from the D structs into the
> `@re-cinq/agent-contracts` code-API package. Image + compute live on the Station's embedded
> `PodTemplateSpec` (ADR-031), realizing §5 below. (Partially superseded — storage only.)

## Context

ADR-024 fixed the execution vocabulary (Factory ⊃ Floor ⊃ AssemblyLine ⊃ Station ⊃
Agent) and ADR-024's "Agent definitions as data" promoted per-task-type config to
`lore.agent_definitions`. Three problems remained under-specified:

1. **The execution image is schizophrenic.** It lives on `lore.agent_definitions.image`
   (merged by `resolveAgentConfig`, two-key gated in the agents route) *and* on
   `settings.dark_factory.execution.image` (resolved by `resolveExecutionImage`, the only
   one that actually reaches the pod). ADR-024 itself says both "execution image is part of
   the Agent definition" (line 40) and "`settings.execution.image` is **the Station's image**"
   (line 82). The column is effectively vestigial.

2. **The AgentDefinition is a thin recipe.** It carries only `model/timeout/prompt`. It
   cannot declare the *resources* a run needs (env, secrets, MCP servers, extra repos), the
   headless tool-access surface (`--allowedTools`, `--permission-mode`, `--append-system-prompt`),
   or how structured results leave the run. The settings UI exposed only model/timeout/a
   prompt-suffix.

3. **The Agent is hardcoded to Claude.** The runner always spawns `claude --print`. ADR-024
   reserves "Agent" for "the tool + a prompt" — *a* tool, not Claude specifically — but there
   is no seam for codex/cursor.

The guiding analogy (from the platform's manufacturing metaphor): an **AgentDefinition is a
Dockerfile/recipe**, an **Agent is the running container**, and a **Station is the running
context that pairs an execution image (and compute) with an Agent**.

## Decision

### 1. The AgentDefinition is a self-describing, declarative recipe
Every Lore declarative resource adopts the Kubernetes envelope — `apiVersion` + `kind` +
`metadata` + `spec` — so a file/stream announces what it is and a loader dispatches on `kind`
(`kubectl apply` style). `apiVersion` (e.g. `lore.re-cinq.com/v1`) carries the schema version;
there is no separate `schema_version` field. `kind: AgentDefinition` now; `kind: StationDefinition`
and `kind: Workflow` reuse the same envelope.

The recipe `spec` is **headless** config (`claude --print` is non-interactive) and **tool-agnostic
where possible**. Beyond today's `model/timeout/prompt`, the `spec` adds: `description`,
`append_system_prompt`, `allowed_tools[]`, `disallowed_tools[]`, `permission_mode`, `max_turns`,
`resources` (env / secrets / mcp_servers / repos / skills / skills_source), `output` (format / schema / select / sinks),
and a `tool_config` raw passthrough for the rarely-tuned long tail. The recipe carries **no
`image` and no compute** — those are the Station's. The full field set + per-property examples
live in `specs/agent-station-model/`.

Two decisions inside the recipe deserve calling out:
- **The model selects the tool.** A `claude-*` model can only run on the Claude adapter; pairing
  a `tool:` field with `model:` only invites contradiction. So there is **no `tool` field** — a
  model→adapter registry derives the `AgentTool` from `model` (unknown → default Claude + warn).
- **`permission_mode` is headless-only: `auto | bypass`.** The interactive modes
  (`default`/`acceptEdits`/`plan`) assume a human at a prompt, which does not exist in `--print`.
  `bypass` = today's `--dangerously-skip-permissions` (default, backward-compatible); `auto`
  enforces `allowed_tools`/`disallowed_tools` via the built-in classifier.

### 2. The Agent is a tool wrapper behind an `AgentTool` port
A new `AgentTool` port abstracts "run this prompt in this workdir with these resources, stream
events, return an exit code". The Claude adapter is the only one shipped now; codex/cursor are
future adapters behind the same interface. Adapters parse their native stream into a **normalized
`AgentEvent`** model so downstream selection/fan-out is tool-agnostic. Headless invariants
(`--print --verbose --output-format stream-json`) are fixed by the runner, never by config. The
Agent is a standalone app: it reads its resolved recipe from `--config <path>` or stdin (the Floor
hands it over — no self-fetch), and exits on the documented 0/2–9 matrix; SIGTERM → graceful stop.

### 3. Output is a configurable, runner-owned fan-out
There are two kinds of output. *Work product* (code edits) stays branch-as-state (commits with
`Lore-*` trailers, ADR-016) — unchanged. *Structured answers* return through the recipe's `output`
block: `format`, an optional `schema` (validated), `select[]` filters over the `AgentEvent` stream
(tool_call / message+contains / tool_result / result / usage), and `sinks[]` (`stdout` / `http` /
`file`). The **runner** owns the fan-out so it works for any wrapped tool (not Claude's native
hooks). This replaces the bespoke feature-planning `result.json` POST-back.

### 4. Privileged recipe fields are gated (security)
The pod holds `GITHUB_TOKEN` + `ANTHROPIC_API_KEY`, so recipe fields that execute commands or
reach arbitrary hosts are privileged:
- **Command execution** — stdio `mcp_servers[].command` and `tool_config` hooks: **two-key gated**
  (admin scope + a CODEOWNERS `dark-factory-approval` PR, reusing `verifyApproval`), the same
  ceremony `image` uses today.
- **Secret refs** — `secrets[].ref` / `headers_secret` / `token_secret` must be a subset of a
  per-repo allowlist (`settings.agent_secrets[]`), enforced at write *and* resolve.
- **Egress hosts** — http sink / http MCP / extra-repo URLs are checked against a per-repo
  allowlist; the NetworkPolicy stays default-deny, so opening a new host needs an ops-gated policy
  change, not just a recipe edit.
- **Literal-secret guard** — API-key/JWT/PEM-shaped strings in `env[].value` are rejected; secrets
  must be references.

### 5. Image + compute belong to the Station (defined; implementation deferred)
A Station is `(execution image + compute + an Agent)`. Its config will become a first-class record
(`StationDefinition` = `{ name, image, cpu, memory, disk, deadline, agent_def }`) so it is the full
running context, not just an image string. The tool binary (claude/codex/cursor) is baked into the
Station's image; the Agent never downloads it (egress lock-down). **This ADR resolves ADR-024's
line-40/line-82 inconsistency in favour of the Station**, but the Station record is **not built in
the first pass** — until then image resolution stays `resolveExecutionImage` /
`settings.execution.image` and compute stays the `job-builder` defaults. The glossary's "Agent
definition" row drops "execution image".

## Alternatives rejected

- **A separate `tool` field** — redundant with (and contradictable by) `model`; the model already
  determines the only adapter that can run it.
- **A `schema_version` integer** — `apiVersion` (the k8s envelope) already versions the document.
- **Modeling all ~40 Claude Code headless settings as columns** — most are rarely tuned; curate the
  load-bearing ones and keep a `tool_config` passthrough for the rest.
- **A new `ExecutionBackend` port for tool/image selection** — ADR-025 already rejected this as
  YAGNI; image flows as a field through the existing `AgentRunner`, and tool selection rides on
  `model`.
- **Building the `StationDefinition` record now** — deferred by decision to keep the first pass to
  the recipe + Agent + security; image/compute plumbing is untouched meanwhile.
- **Relying on Claude's native `SessionEnd type:http` hook for output** — not portable to
  codex/cursor; the runner owns fan-out instead (the hook remains available via `tool_config`).

## Consequences

- **Positive.** "AgentDefinition" stops being a stub: operators edit every recipe field (the
  Agents UI no longer exposes only a prompt-suffix). Tool choice is a model detail, so codex/cursor
  drop in behind `AgentTool` without schema churn. Output is declarative and tool-agnostic. The
  command/host-reaching fields that this expressiveness introduces are gated, closing an RCE/exfil
  surface. The k8s envelope makes recipes self-describing and `--config`/stdin-loadable on any
  machine.
- **Cost / migration.** New JSONB columns on `lore.agent_definitions` (a new append-only migration);
  existing `settings.task_overrides[type].system_prompt_suffix` migrates to `append_system_prompt`.
  `runClaudeCode` is refactored to sit behind `AgentTool` while preserving its signature and
  `pipeline.llm_calls` usage accounting. The local runner gains recipe parity with the cluster path.
- **Follow-up (separate effort).** The `StationDefinition` record (table + port + UI + Station-first
  resolution + compute sizing), after which `agent_definitions.image` is dropped and
  `resolveExecutionImage`/`settings.execution.image` retired.
- The canonical glossary stays [`specs/glossary.md`](../specs/glossary.md); this ADR enriches the
  "Agent definition" and "Station" rows there.

## Update (2026-08): the `resources.mcp_servers` seam, realized

The `resources.mcp_servers` field from Decision 1 is no longer schema-only. Agent recipes now carry
a live Lore MCP endpoint, and the ai-agent-subsystem controller renders it into the headless `claude`
invocation via `--mcp-config` (see [ADR-031](./ADR-031-agent-station-crds.md)). Two points settle how
it lands inside Decision 4's security model:

- **Transport is `http`, not stdio.** A shared `lore-mcp` gateway — the `apps/mcp-server` process run
  with `LORE_MCP_HTTP=1` + `LORE_MCP_SERVER_MODE=agent` — serves the read/memory/search tool subset
  over MCP-over-HTTP behind a public `:443` host with bearer auth. Because the entry is reached over an
  egress-host-checked `http` URL (Decision 4, "Egress hosts"), the stdio `mcp_servers[].command`
  two-key gate (Decision 4, "Command execution") does not apply — nothing executes in the pod.
- **The agent definition carries it.** *(Retired 2026-10-31: the in-repo Floor's `agentDefToCrds`
  catalog sync used to render this onto the recipe CR alongside `disallowed_tools`; see the
  2026-10-31 updates below.)* Each shipped agent definition that reaches Lore
  (`libs/shared/src/agent-defaults/*.md`, loaded into floor pipelines by `withAgentDefinitions`)
  carries `config.mcp_servers: [{ name: lore, transport: http, url: ${LORE_MCP_URL}, visit_token: {
  audience: lore, scopes: [context:read, context:write] } }]` with no `headers_secret`
  ([specs/visit-gateway-token](../specs/visit-gateway-token/spec.md) FR-045) and no
  `disallowed_tools`, while the `lore-mcp` gateway in `agent` mode omits `lore_create_pipeline_task`
  and the laptop-only tools ([validated by asks for a lore gateway token and omits headers_secret on every shipped agent definition that configures the lore MCP server @87eff486](../libs/shared/src/outbound/project/agents/agent-defaults-visit-token.acceptance.test.ts#L34), [validated by declares no disallowed_tools on shipped lore agents, leaving tool scoping to the gateway and visit_token scopes @407d15fd](../libs/shared/src/outbound/project/agents/agent-defaults-visit-token.acceptance.test.ts#L54), [validated by omits laptop-only pipeline tools and lore_create_pipeline_task in agent mode @ab3e9662](../apps/mcp-server/src/transport/build-mcp-server.test.ts#L59)).

The rest of the seam (`output` fan-out, the `AgentTool` port for codex/cursor, the `StationDefinition`
record) stays designed-but-unrealized, so this ADR remains **in progress**.

## Update (2026-08): the `resources.skills` seam (registry-fetch)

`resources` gains **`skills`** (string[] names) + **`skills_source`** (a registry base URL), so a
station carries the skills + org settings a fully-configured Claude Code session has — the run's
agent isn't just prompt + tools. The seam is **consumer-agnostic**: the recipe declares intent + a
URL; the ai-agent-subsystem init **fetches** and knows nothing of the registry.

- **Mechanism, not content.** The subsystem bakes no skills. Its init fetches
  `<skills_source>/settings.json` (org session hooks) and `<skills_source>/<name>.tar.gz` per named
  skill, extracting them into the run's `$HOME/.claude` (HOME=/agent), where headless `claude --print`
  auto-loads user-scope skills + settings trust-free (project scope under cwd `/` is skipped). It also
  stages the target repo's own `.claude/skills`. The Claude adapter emits `--settings`; skills need no
  flag. A recipe URL never enters the init's shell (read from `$AGENT_SKILLS_SOURCE`); names are
  validated.
- **Lore is the registry.** The `lore-mcp` gateway serves the curated agent skill bundles +
  `settings.json` (baked into *its* image — Lore content in a Lore service, never the subsystem);
  `agentDefToCrds` renders `skills_source: <gateway>/skills` + the per-task-type skill names.
- **Amended 2026-11-10: the registry also serves the org catalogue.** A name that is not a baked folder is looked up in `lore.skill_definitions` through lore-api and served as `<name>/SKILL.md` (a baked skill wins), to pods inside the cluster only (a request through the ingress gets the baked skills alone), so the skills picked on an agent's form (`config.skills`) reach its pod without an image build (`specs/org-skills` FR-021, `specs/lore-agents` FR-SKILLS).
- **Amended 2026-11-11: a skill's model follows the agent.** The pod sends the agent's model in `X-Agent-Model` when it fetches skills, and the registry drops the frontmatter `model:` line of a catalogue skill whose model runs on a different CLI than the agent's (`harnessOfModel`), so the skill inherits the agent's model instead of naming one its CLI cannot run; baked skills are never changed. Requests under `/skills/verbatim/` are served unchanged, and an agent definition selects that prefix by its `adjust_skill_models` flag (off ends `config.skills_source` in `/verbatim`). Storage stays verbatim (`specs/org-skills` FR-025, FR-026, `specs/lore-agents` FR-SKILLS).
- **Why fetch, not baked or inline.** Baking Lore skills into the subsystem image would make it
  Lore-aware; inlining content bloats the CR and can't carry multi-file skills. A name + URL keeps the
  subsystem agnostic and is exactly the "define in Lore, referenced by name" model.
- **Security.** Skill *names* + a URL are inert references (no gate). Executable content (a skill's
  frontmatter hooks, the `settings.json` hooks) is org-authored and org-hosted. A future recipe-supplied
  *inline* hooks/settings field would be two-key gated per Decision 4.

## Update (2026-10-31): the floor is the only store of agent definitions

The recipe this ADR describes is now a floor definition of kind `agent_definition`
(#3995, ADR-049): its `settings` are the organisation default and its `variants` map
holds one entry per repo override. lore-api reads and writes it only through
`FloorAgentDefs` (`libs/shared/src/outbound/project/agents/agent-defs-floor.ts`), and a
repo's override is saved through the same agent-definitions API as before, landing in
that repo's variant. The `lore.agent_definitions` table, whose JSONB columns the
Consequences above planned, is dropped by migration 0122, after the per-repo overrides
it still held were moved onto the floor once on 2026-10-31. The two-key gate on a
repo's `image` (Decision 4) is unchanged: it guards the variant write. The shipped md
files in `libs/shared/src/agent-defaults/` seed an agent only when the floor holds none
of that name.

## Update (2026-10-31): an agent is declared once, in its md file

The pipeline files under `libs/assembly-lines/src/floor-pipelines/` no longer carry
an `agent_definitions` block. An agent's whole seed definition, the `settings` the
floor is given (`model`, `image`, `timeout_minutes`, `prices`, `config` with its
`skills`, `mcp_servers`, `pod_resources` and `env`) and its prompt, is
`libs/shared/src/agent-defaults/<name>.md`: frontmatter and body. A station only names
its agent, and `withAgentDefinitions`
(`libs/shared/src/outbound/project/agents/pipeline-agents.ts`) builds each named
agent's definition from its file when a pipeline is loaded; the pipeline lint fails a
file that still carries the block, or a station naming an agent with no file
(`specs/external-floor` FR2.15). The move handed the floor the same 28 agent bodies
it was given before.
