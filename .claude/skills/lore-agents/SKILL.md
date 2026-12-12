---
name: lore-agents
description: View this repo's Lore agent definitions (model, timeout, prompt, image) — list the resolved definitions and see which come from the repo's own .lore/agents/ files. Changes are a .lore/agents/<name>.md file, not an API call.
---

You are helping a developer look at the **agent definitions** for the repo they're
in. An *agent definition* is the per-task-type config (model, timeout, prompt,
image) an Agent runs from — config, not a run (ADR-024). Agent definitions live
on the floor: a definition's `settings` are the organisation default, and a repo's
override is that repo's entry in the definition's `variants`. Every repo inherits
the org default and may override any field of any definition.

This skill only **reads**. Nobody edits an agent through the web UI or the API any
more: a repository changes its agents with files in its own `.lore/agents/` folder,
merged to its default branch, and the organisation changes its defaults through
its organisation pack (`LORE_PACK_REPO`).

## Prerequisites

- Confirm `pwd` is inside the target repo; derive `owner/repo` from the git remote.
- Need `LORE_API_URL` and a read-scoped token. Bail with a clear message if either
  is missing.

## Operations

**List** the repo's resolved agent definitions (org defaults overlaid with repo overrides):
```
curl -fsS -H "authorization: Bearer $TOKEN" \
  "$LORE_API_URL/api/repos/<owner>/<repo>/agent-definitions"
```
Each entry has `name, model, timeout_minutes, prompt, image, execution_mode,
review_required, project_id, config`. `project_id: null` means the value is inherited
(no repo variant yet); otherwise it names the repo's variant key. A skills source
ending in `/verbatim` in `config.skills_source` means the agent's skills are served
unchanged instead of adjusted to the agent's model.

**Resolve one** agent (what a runner would fetch):
```
curl -fsS -H "authorization: Bearer $TOKEN" \
  "$LORE_API_URL/api/repos/<owner>/<repo>/agent-definitions/<name>"
```

**Where each value comes from** (Lore, the organisation pack or the repository's own
file, with a link to that file):
```
curl -fsS -H "authorization: Bearer $TOKEN" \
  "$LORE_API_URL/api/repos/<owner>/<repo>/pack"
```

## Changing an agent

- To change an agent for this repo, write `.lore/agents/<name>.md` (frontmatter holds
  the settings, the body the prompt; a file holds only what it changes) and open a
  pull request. Lore applies it from the head of the default branch after the merge.
  The `lore/pack` check on the pull request lints the file first. Help the developer
  write the file; do not call the API to do it.
- `POST /api/repos/<owner>/<repo>/agent-definitions` and `PUT` and `DELETE` on
  `.../agent-definitions/<name>` answer `410` and name `.lore/agents/`. The same
  goes for `PUT` and `DELETE /api/agent-definitions/<name>` on the organisation's
  defaults, which are changed in the organisation pack. Do not try to route around
  either.
- The md files in `libs/shared/src/agent-defaults/` (an agent's whole definition:
  settings in the frontmatter, prompt in the body; the pipeline files only name it)
  only seed an agent the floor does not hold yet, so a PR to one does not change a
  saved agent.
- `image` changes like any other field: it is a reviewed change to the file, and the
  repository's own merge rules decide who may merge it.

## Help

<!-- lore-help:begin -->
**Summary.** Inspect this repo's agent definitions — the model, timeout, prompt and image each task type runs with — and where each value comes from.
**Usage:** `/lore-agents [what you want to know or change, in plain English]`
**Use when.** You want to see what a task type runs with for this repo, or need a different model, a longer timeout or a tweaked prompt for this repo only (the change is a `.lore/agents/<name>.md` file, which the skill helps you write).
**Not for.** Inspecting a *run* — a definition is config, not execution (ADR-024); for runs use `lore_get_pipeline_status` and `lore_get_task_logs`. Editing through the API: the write routes answer `410`.
**Examples**
- `/lore-agents` — lists the repo's resolved definitions; `project_id: null` marks a value still inherited from the org default
- `/lore-agents "put review on haiku"` — shows the current definition, then drafts `.lore/agents/review.md` with the new model for a pull request
- `/lore-agents "where does the review prompt come from"` — reads the repo's pack to name the layer and file that set it
**Related:** `/lore-init`
<!-- lore-help:end -->
