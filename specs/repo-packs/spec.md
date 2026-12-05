# Feature Specification: Repository packs

| Field     | Value                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------- |
| Feature   | Repository packs: a repository's own agents, skills and assembly lines                                  |
| Status    | In Progress                                                                                             |
| Created   | 2026-12-04                                                                                              |
| Owner     | Bogdan                                                                                                  |
| Builds on | [specs/client-packs](../client-packs/spec.md), [specs/lore-agents](../lore-agents/spec.md)              |
| ADR       | [ADR-030](../../adrs/ADR-030-agent-definition-recipe-and-tool-seam.md), Decision 4                      |

A repository changes how Lore's agents work for it by committing files to a `.lore/` folder on its default branch. The folder is a pack of the repository's own: it can override anything the organisation pack supplies (agents, skills, assembly lines) and add new lines to try out. The web UI stops editing agents and shows where each value comes from.

## Problem Statement

A repository's agents are changed today on the repo's Agents tab. The change is saved straight onto the floor as that repository's variant. Three things are wrong with that.

- Nobody reviews it. An admin token is enough to change a prompt, a model, the MCP servers a pod connects to or the environment it runs with. Only `image` asks for a second approval ([specs/two-key-approval](../two-key-approval/spec.md)).
- It leaves no history a person can read. The floor keeps versions, but not who asked for the change or why.
- It goes stale without anyone noticing. In September 2026 the form saved a full copy of the `code-review` prompt as re-cinq/lore's override, and every later change to the shipped prompt missed that repository until the copy was cleared by hand.

The organisation pack ([specs/client-packs](../client-packs/spec.md)) already answers all three for the organisation's defaults: the configuration is a git repository, changed by pull request, and the UI shows a pack-managed agent read-only. This feature gives each repository the same thing, in the repository itself.

## User Stories

- As a developer on a repository, I change the prompt of the agent that reviews my team's pull requests by opening a pull request against `.lore/agents/`, so my team reviews the change and can find it later in git history.
- As a developer, I add a new assembly line under `.lore/lines/` and start it by hand on my repository, so I can try a line before proposing it for the organisation pack.
- As a team lead, I see on the repo's Agents tab which values come from Lore, which from the organisation pack and which from our repository, each with a link to the file that set it.
- As an organisation admin, I know that nothing changes what an agent pod runs without a merged pull request that an owner of the path approved.

## Layout

- **FR-RP-01**: A repository's pack is the `.lore/` folder at the root of its default branch. Lore reads three places in it: `.lore/agents/<name>.md`, `.lore/skills/<name>.md` and `.lore/lines/<line>/assembly-line.yaml` with that line's own agents in `.lore/lines/<line>/agents/<name>.md`. Every other file under `.lore/` (`test-commands.yml`, `dod.md`, `ingest.yml`) keeps its present meaning and is not a pack file. A line's file is read under that name alone: `pipeline.yaml`, the name the organisation pack still reads, is refused here. ([validated by loads .lore/agents/reviewer.md, .lore/skills/acme-review.md and the line triage-experiment as exactly one agent, one skill and one line @50b266c3](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L58), [validated by neither loads nor refuses .lore/test-commands.yml, .lore/dod.md and .lore/ingest.yml @a1aed7a8](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L386), [validated by refuses a pack-folder file at a path Lore does not read, naming the path in the repository @baa70217](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L401), [validated by reads .lore/lines/triage-experiment/agents/triager.md as the line's own new agent triager @9212e2ff](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L525), [validated by reads .lore/lines/code-review/assembly-line.yaml, named like a line the layers below hold, as the line code-review @e94da50e](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L694), [validated by refuses %s as a path Lore does not read](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L708), [validated by refuses .lore/skills/acme-review.yaml, a skills file that is not markdown, under its path in the repository @bb0a3649](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L654), [validated by takes %s](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L777), [validated by leaves %s](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L788))
- **FR-RP-02**: The file formats are the organisation pack's: an agent file is frontmatter (settings) and a body (prompt), a skill file is a catalogue skill, a line file is a floor pipeline file. A skill or line file is refused here for the reason the organisation pack's linter gives at the matching path, with one exception: a `${NAME}` placeholder, which the organisation pack fills in from Lore's own environment, is refused in a repository's line file and in the frontmatter of its agent files, because that environment holds what no repository may read. A placeholder the layers below wrote is left for the sync to fill in. ([validated by refuses .lore/agents/reviewer.md for its unknown key modle, and still loads the skill and the line @3d7b96bd](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L287), [validated by refuses .lore/agents/reviewer.md that holds a prompt and no frontmatter block, as the organisation pack does @cdca8e28](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L312), [validated by takes review_required: true in .lore/agents/reviewer.md as Lore's own key, which is no floor setting @dd37a39a](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L328), [validated by refuses .lore/agents/reviewer.md whose review_required is the text yes-please @38fdff2f](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L340), [validated by refuses .lore/skills/Bad_Name.md for its name, under its path in the repository @9b31221f](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L469), [validated by marks .lore/skills/tdd-start.md as a replacement of the tdd-start the layers below hold @66ade418](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L483), [validated by refuses .lore/agents/reviewer.md whose frontmatter holds %s](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L168), [validated by keeps ${LORE_DB_PASSWORD} in the body of .lore/agents/reviewer.md as the text of the prompt @0e8a137a](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L192), [validated by keeps ${LORE_DB_PASSWORD} in .lore/agents/reviewer.extra.md as the text it appends to the prompt @6700d099](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L640), [validated by refuses the line triage-experiment when its file names ${LORE_DB_PASSWORD} @67f26171](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L207), [validated by leaves ${LORE_AGENT_IMAGE}, a placeholder of the layers below, as it is in merger's settings @c514d91c](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L227), [validated by refuses or reads %s for the reason the organisation pack gives at that path](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L733))
- **FR-RP-03**: An agent file, in `.lore/agents/` or in a line folder, holds only what it changes. A setting the frontmatter leaves out is inherited, per field and per key of `config`, and so is the prompt when the file has no body. A file may also extend the inherited prompt, appending its text to it, in the form the organisation pack uses for an extension. An agent nothing below supplies has nothing to inherit, so its file holds a prompt, an image and `timeout_minutes`. One file sets an agent: a second file that names it is refused, the extension when the other is a full file. ([validated by keeps model alone as what .lore/agents/reviewer.md sets, and inherits its image, timeout, config and prompt @3338ee58](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L91), [validated by replaces the inherited prompt with the body of .lore/agents/reviewer.md and sets nothing else @71cc84bb](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L103), [validated by puts the env the file sets over the inherited config key by key, keeping the inherited skills @558f1d69](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L115), [validated by gives merger, which inherits no config, the env .lore/agents/merger.md sets as its whole config @96cded34](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L131), [validated by adds no config to merger when .lore/agents/merger.md sets its timeout alone @6dfa3b2d](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L143), [validated by replaces the whole inherited env when .lore/agents/reviewer.md sets another env name, keeping the inherited skills @18fa44f8](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L156), [validated by appends .lore/agents/reviewer.extra.md to the inherited prompt and sets nothing @4f3ef75d](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L237), [validated by reads .lore/agents/acme-helper.md, which nothing below supplies, as a new agent holding all the file sets @ada4ec04](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L252), [validated by refuses the new agent .lore/agents/acme-helper.md when it has no %s](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L264), [validated by refuses .lore/agents/ghost.extra.md, an extension of an agent nothing below supplies @918dbc87](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L351), [validated by refuses .lore/agents/reviewer.extra.md when .lore/agents/reviewer.md already sets reviewer, and keeps the file's model @085a1ab2](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L366), [validated by reads a line folder's reviewer.md that sets model alone as an override that inherits the rest, and a reviewer.extra.md as an extension @076ec2ea](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L545), [validated by refuses .lore/lines/triage-experiment/agents/reviewer.md when .lore/agents/reviewer.md already sets reviewer @74fc57a2](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L577), [validated by refuses .lore/lines/second-line/agents/triager.md when .lore/lines/first-line/agents/triager.md already sets triager @9f294796](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L618))
- **FR-RP-04**: Values are layered, lowest first: what Lore ships, then the organisation pack, then the repository's `.lore/`. A repository file wins over both for runs of that repository and changes nothing for any other repository. ([validated by leaves the layers below as they were when a repository overrides reviewer and the line code-review, so no other repository gets its settings @595ab450](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L670))

## Reading and sync

- **FR-RP-05**: Lore reads `.lore/` only at the head of the repository's default branch. It never reads it from a pull request's head or from any other branch, so a pull request cannot change the agent or the line that reviews or merges it. ([validated by reads acme/widgets at the head of its default branch and returns the files under .lore/agents, .lore/skills and .lore/lines, each read at that commit @72eb10f4](../../apps/lore-api/src/work/pack/fetch-pack.test.ts#L71))
- **FR-RP-06**: A push to the default branch that touches `.lore/agents/`, `.lore/skills/` or `.lore/lines/` syncs that repository, and a scheduled catch-up syncs every onboarded repository whose default branch head differs from the commit last applied.
- **FR-RP-07**: A sync is idempotent and removal-aware, as the organisation pack's is: only a file whose content changed writes anything, and a file removed from `.lore/` takes its values away, leaving what the layers below supply.
- **FR-RP-08**: A file that cannot be read, or that the linter refuses, is skipped with its reason and the rest of the folder is applied; what the last good sync applied for that file stays. A repository that cannot be reached keeps what it has. ([validated by refuses .lore/agents/reviewer.md for its unknown key modle, and still loads the skill and the line @3d7b96bd](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L287), [validated by appends .lore/agents/reviewer.extra.md to the inherited prompt when .lore/agents/reviewer.md beside it is refused for its unknown key modle @caa5e881](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L596), [validated by skips .lore/agents/reviewer.md with the reason when it cannot be read, and returns the skill beside it @44f8268d](../../apps/lore-api/src/work/pack/fetch-pack.test.ts#L107), [validated by fails as a whole when the repository's head cannot be read @afff7207](../../apps/lore-api/src/work/pack/fetch-pack.test.ts#L131))
- **FR-RP-09**: Each repository's last sync is stored: the commit applied, when, what the folder supplies and the files refused with their reasons.

## Agents

- **FR-RP-10**: A repository agent file may set any field an organisation pack agent file may set, including `image`, `config.mcp_servers` and `config.env`.
- **FR-RP-11**: A repository agent file named like an agent the layers below supply is written as that repository's `variants` entry of the floor's agent definition, the entry the Agents tab writes today, so a run picks it up the way it picks up an override now.
- **FR-RP-12**: A repository agent file whose name nothing below supplies is a new agent of that repository. It can only be named by that repository's own lines.
- **FR-RP-13**: The variant holds exactly what the file sets. A sync replaces the whole variant, so a field the file no longer sets is inherited again.
- **FR-RP-14**: A sync of the organisation pack keeps every repository's variant (client-packs FR-C-007); a sync of a repository changes no organisation default.

## Skills

- **FR-RP-15**: A repository skill file named like a skill the catalogue or the organisation pack holds replaces it for runs of that repository; any other name is a new skill for that repository.
- **FR-RP-16**: The skills registry serves a pod the repository's version of a skill when the run's repository has one, and the organisation's otherwise. A repository's skill is never served to a run of another repository, nor from the gateway's public host.
- **FR-RP-17**: A repository skill is not installed on developer machines; the local skills sync keeps installing the organisation's catalogue only.

## Assembly lines

- **FR-RP-18**: A line folder whose name no shipped or organisation pack line has is a new line of that repository. It is put on the floor under an id that names the repository (`<owner>-<repo>-<line>`), so two repositories can each have a line called `triage-experiment`.
- **FR-RP-19**: A repository line names only stations that exist and agents that the repository, the organisation pack or Lore supplies; a line that names anything else is refused, naming it. ([validated by lets the line triage-experiment name acme-helper, an agent of .lore/agents/ @33b6bc6b](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L491), [validated by refuses the line triage-experiment when it names nobody-home, an agent nothing supplies @00b9ba22](../../apps/lore-api/src/work/pack/repo-pack-loader.test.ts#L506))
- **FR-RP-20**: A new repository line is started by a person from the repository's page, or by an outside service through the line-start route, for that repository only. No Lore loop, tick or event starts it.
- **FR-RP-21**: A line folder removed from `.lore/lines/` is archived on the floor. A run already started finishes on the version it started with.
- **FR-RP-22**: A line folder named like a shipped or organisation pack line holds the repository's own version of that line, and replaces it for that repository's runs only. Every place Lore starts a line, and every sweep that answers one of its stations, resolves the line for the run's repository first.
- **FR-RP-23**: A repository's version of a shipped line is refused when it lacks a station that Lore answers by name for that line, naming the station.

## Review is the guard

- **FR-RP-25**: The Lore-owned files onboarding commits include a CODEOWNERS entry for `.lore/agents/`, `.lore/skills/` and `.lore/lines/`, added only where the repository's CODEOWNERS file does not already name those paths.
- **FR-RP-26**: The auto-merge loop does not merge a pull request that touches those paths by itself, as it does not for any CODEOWNERS path today ([specs/protected-branch-merge](../protected-branch-merge/spec.md)).
- **FR-RP-27**: A pull request that changes a pack file gets a check that runs the pack linter over the `.lore/` folder at its head and fails naming each refused file with its reason. The check reads the files as text; nothing in them is applied before the merge.
- **FR-RP-28**: There is no second approval beside the pull request: a change of `image` is a reviewed change to a file, and no route asks for an approval pull request.

## What the web UI shows

- **FR-RP-29**: The repository's Agents tab shows each agent's resolved definition read-only. For every value it names the layer that set it (Lore, organisation pack, repository) and links to the file at the commit it was read from.
- **FR-RP-30**: The Agents tab shows the repository's last sync: the commit applied, when, and each refused file with its reason.
- **FR-RP-31**: No page creates, edits or removes an agent definition or a repository's override, and the routes that did answer `410` with a sentence naming `.lore/agents/` or the organisation pack ([specs/lore-agents](../lore-agents/spec.md)).

## Moving what exists

- **FR-RP-32**: Each repository variant the floor holds when this ships is exported once as a pull request on that repository adding `.lore/agents/<name>.md` with exactly the fields the variant overrides. A prompt that equals the organisation default's is left out of the file.
- **FR-RP-33**: Until a repository's export is merged, its variants stay on the floor as they are; its first sync after the merge replaces them with what the files say.
- **FR-RP-34**: The repository write routes are removed only after every repository's export pull request is merged or closed.

## Out of Scope

- A pack per team that spans several repositories. A team shares configuration through the organisation pack.
- Client code. A repository line that needs logic of its own uses a separately deployed stations service, as an organisation pack line does (client-packs, Pack Pipelines).
- Reading `.lore/` from a branch other than the default branch, including a way to try a pack file before it merges (see OQ-2).
- Changes to how the organisation pack is written or synced.

## Open Questions

- **OQ-1**: CODEOWNERS guards a path only where the default branch's rule requires a code owner's review. Does a sync apply `image`, `config.mcp_servers` and `config.env` from a repository whose default branch has no such rule, or refuse those fields there and say why?
- **OQ-2**: Editing a prompt in the UI and running a station again was the quick way to try a change. What replaces it: running one station of an existing run with the agent file from a named branch, for admins only, or nothing beyond a new test line?
- **OQ-3**: An install with no organisation pack (`LORE_PACK_REPO` unset) changes its organisation defaults in the UI today. Once the form is gone, is an organisation pack required to change a default, or does such an install keep an edit route?
- **OQ-4**: Does a repository's sync need the App's installation on that repository to carry more than it does today? Reading contents at the default branch is already granted; the pull request check of FR-RP-27 writes a check run.
- **OQ-5**: How does a repository's skill reach the registry: synced into the catalogue with the repository's id (`lore.skill_definitions.project_id`, reserved for this), or read from the repository when a pod asks?

## Ownership

- The Lore platform team owns the sync, the linter, the registry change and the Agents tab.
- A repository's owners own its `.lore/` folder and what its agents do with it. Lore checks a file's shape, never whether a prompt is a good one.
