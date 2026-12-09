# Feature Specification: POST /api/repos/:owner/:repo/workflow-update

| Field      | Value                                                                              |
| ---------- | ---------------------------------------------------------------------------------- |
| Feature    | One repository's workflow update, on request                                       |
| Status     | In Progress                                                                        |
| Created    | 2026-12-07                                                                         |
| Owner      | Platform Engineering                                                               |
| Route      | `POST /api/repos/:owner/:repo/workflow-update`                                     |
| Auth scope | `write`, and `write` on the repository                                             |
| Module     | `apps/lore-api/src/transport/routes/repos/workflow-update.ts` → `apps/lore-api/src/work/repo/request-workflow-update.ts` |

POST /api/repos/:owner/:repo/workflow-update asks for the pull request that brings one repository's Lore workflows up to date now, instead of waiting for the hourly `reconcile-repos` sweep to reach the repository.

## Problem Statement

A release that raises a workflow's version makes every onboarded repository read as out of date. The sweep opens the pull requests itself, 25 repositories a pass, so on a large install a repository can wait hours and its team cannot tell when its turn comes. Update setup replaces the file at once, and needs admin on the repository, because it also sets the secret, the variable and the webhook. A workflow update is a commit and a pull request, which is `write` under [ADR-054](../../../adrs/ADR-054-github-decides-who-can-open-a-repository.md). What the sweep and this request run is specified in [`specs/machine-callers-own-credentials`](../../machine-callers-own-credentials/spec.md), FR-673 to FR-691.

## Interface

- **Method + path**: `POST /api/repos/{owner}/{repo}/workflow-update`
- **Auth**: bearer token with the `write` scope; a person also needs `write` on the repository at GitHub. A token that is no person's session is served as on the other repository routes.
- **Request**: no body.
- **Response** `202`: `{ok: true, repo}` (`RepoWorkflowUpdate` in `openapi.json`): the request was taken. The pull request is opened by the stations, usually within a minute.
- **Refusals**: `400` for a mirror, `403` for a person without `write` on the repository and for a repository whose GitHub App installation is suspended or uninstalled, `409` for a repository whose onboarding pull request has not merged.

## Behavior

- The route answers `202` and puts one `repo.workflow_update.requested` event naming the repository on the bus. ([validated by answers a person 202 and puts one event naming the repository on the bus @e850d556](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L112), [validated by puts one event naming the repository on the bus, carrying whether the repository moves are on @582ebd17](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L81))
- It makes no call to GitHub while it serves the person: the stations open the pull request, as Lore's App. ([validated by makes no call to GitHub while it serves the person: the pull request is the stations' to open, as the App @b3a911fa](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L196))
- The event carries whether the install has the repository moves on (`LORE_REPOSITORY_MOVES`), since the stations hold no copy of that switch. ([validated by carries the install's repository moves switch in the event, since the stations hold no copy of it @079eb904](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L204), [validated by carries the moves as off when the install has not switched them on @1e538183](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L101))
- A person with only read on the repository is refused with `403`, and nothing is written to Lore or GitHub. ([validated by refuses a person with only read on the repository with 403, writing nothing to Lore or GitHub, while admitting a person with write past the guard with no GitHub write @f33a3d12](../../../apps/lore-api/src/transport/http/route-levels.acceptance.test.ts#L1374))
- A repository whose onboarding pull request has not merged is refused with `409`, a mirror with `400` and a repository whose App installation is not active with `403`, each with the reason, and each with no event and no audit row. ([validated by refuses a repository whose onboarding pull request has not merged with 409 and produces no event and no audit row @41237c3a](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L249), [validated by refuses a repository that is another repository's mirror with 400 and produces no event and no audit row @b7df0f54](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L257), [validated by refuses a repository whose App installation is suspended with 403 and produces no event and no audit row @8a08158d](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L265), [validated by refuses a repository whose onboarding pull request has not merged, with the reason, and produces no event @e9a1ca31](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L179), [validated by refuses a mirror with the reason and produces no event @5002ebc4](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L197), [validated by refuses a repository whose App installation is not active, with the reason, and produces no event @31d8e40d](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L214))
- Two requests for a repository in the same minute carry the same dedupe key, so the bus keeps one event and the stations run once; a request in a later minute is a new event. ([validated by gives two requests in a row the same dedupe key, so the bus keeps one event and the stations run once @13156062](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L215), [validated by produces one event for two requests in a row, so the stations run the case once @8f717fa8](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L152), [validated by produces a new event for a request in a later minute @81305305](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L163))
- Each request the route takes writes one `pipeline.audit_log` row of type `workflow_update_requested`, naming the person by GitHub numeric id, the repository and the event. ([validated by writes one audit row naming the person by GitHub numeric id, the repository and the event @ed107201](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L135), [validated by writes an audit row naming the person by GitHub numeric id, the repository and the event @43ab12dd](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L112))
- A token caller is served, and its audit row names no person. ([validated by serves a token caller as other repository routes do, naming no person in the audit row @69645800](../../../apps/lore-api/src/transport/routes/repos/workflow-update.acceptance.test.ts#L228), [validated by names a token caller as no person in the audit row @12f5e4f0](../../../apps/lore-api/src/work/repo/request-workflow-update.test.ts#L144))

## Out of Scope

- What the stations do with the event: the files, their form, the branch, the pull request and the recorded error are the sweep's (`specs/machine-callers-own-credentials` FR-673 to FR-691).
- Update setup (`POST /api/onboard {reonboard: true}`), which stays `admin`: this route sets no webhook, variable or secret.
