# GitHub setup for a Lore install

Lore needs a GitHub App before it is installed, and a GitHub organization owner creates it. When you finish this page you have every GitHub value the [install tutorials](install/README.md) ask for.

| What | Who creates it | What Lore uses it for |
| ---- | -------------- | --------------------- |
| [A GitHub App](#1-the-github-app) | an owner of your GitHub organization | reading and writing repositories, issues and pull requests as Lore, and [signing people in to the web UI](#2-sign-in-through-the-app) |
| [The reviewer App](#3-the-reviewer-app) | an owner of your GitHub organization | reviewing the pull requests Lore opens itself, with comments on the changed lines, and approving pull requests for the auto-merge loop |

You need the hostnames of the install first. This page writes them as:

| Placeholder | Meaning | Example |
| ----------- | ------- | ------- |
| `<ui host>` | the web UI | `lore.example.com` |
| `<api host>` | the Lore API | `lore-api.example.com` |
| `<org>` | the GitHub organization. With several, the main one: the organization that owns the App | `acme` |

## 1. The GitHub App

Open **GitHub → Organization settings → Developer settings → GitHub Apps → New GitHub App**.

| Field | Value |
| ----- | ----- |
| GitHub App name | anything unique on GitHub, for example `lore-<org>`. GitHub derives the App's **slug** from it; note the slug |
| Homepage URL | `https://<ui host>` |
| Setup URL | `https://<ui host>/settings/github/callback` |
| Callback URL | `https://<api host>/api/auth/callback`. On the **API** host: lore-api runs the sign-in |
| Expire user authorization tokens | **on** |
| Request user authorization (OAuth) during installation | off |
| Webhook → Active | **on** |
| Webhook URL | `https://<api host>/api/webhook/github-app`. On the **API** host. This is the App's own webhook, which tells Lore when the App is uninstalled or loses access; Lore still installs a webhook on each repository itself when the repository is onboarded |
| Webhook secret | a random string (`openssl rand -hex 32`). Keep it: it goes in the Secret `github-app-credentials` under the key `webhook-secret` (`GITHUB_APP_WEBHOOK_SECRET`), and it is not `lore-webhook-secret`. The install chart takes it as `secrets.githubApp.webhookSecret`; left empty, the chart generates one, which you copy from that Secret into this field after the install |
| Where can this GitHub App be installed? | For one organization: **Only on this account**. For several organizations (`global.github.orgs`): **Any account**, because GitHub lets an App that is limited to its own account be installed nowhere else. Lore still serves only the organizations you list |

### Permissions

On the same form, under **Permissions**, open **Repository permissions** and set these ten. After the App exists they are under **Organization settings → Developer settings → GitHub Apps → Edit → Permissions & events**.

| Permission | Access | What Lore does with it |
| ---------- | ------ | ---------------------- |
| Actions | Read and write | reads a failed CI job and its log, so an agent fixes what CI reported. At onboarding, the last station (`onboard-start-ingest`) enables `lore-ingest.yml` and `lore-tests.yml` when they are disabled and dispatches them on the default branch to start the first ingestion; merge-check does the same when an onboarding pull request merges. Without the write access the station reports a gap and does not fail |
| Checks | Read and write | reads CI results on a pull request, and posts its own review as the `lore/code-review` check |
| Contents | Read and write | reads code, specs and ADRs; pushes branches and commits; merges pull requests |
| Issues | Read and write | reads the backlog; files, labels, comments on and closes tickets |
| Metadata | Read-only | GitHub selects it for every App |
| Pull requests | Read and write | opens, reviews, comments on, updates and merges pull requests |
| Secrets | Read and write | onboarding sets the repository secret `LORE_INGEST_TOKEN` on every run; the repository's CI uses it to post to Lore. Nobody sets it by hand |
| Variables | Read and write | onboarding sets the repository variable `LORE_INGEST_URL` on every run. Nobody sets it by hand. Its value is the stations deployment's `LORE_INGEST_URL`, the public lore-api URL (for example `https://<api host>`), set from the chart value `lore-stations.ingestUrl` (the stations subchart value in the umbrella chart; the install chart sets it under `lore-platform.lore-stations.ingestUrl`) |
| Webhooks | Read and write | creates the repository's webhook at onboarding |
| Workflows | Read and write | the onboarding pull request adds files under `.github/workflows/`. GitHub refuses any push that changes a workflow file without it |

One more, only in one case:

| Permission | Access | When |
| ---------- | ------ | ---- |
| Administration | Read-only | the auto-merge loop is switched on for a repository whose default branch has no ruleset that asks for an approval. Lore then has to read the classic branch protection before it merges, and refuses to merge when it cannot |

Under **Organization permissions**, set one:

| Permission | Access | What Lore does with it |
| ---------- | ------ | ---------------------- |
| Members | Read-only | at sign-in, asks GitHub whether the person is a member of `<org>`, or of one of the listed organizations. Without it GitHub answers 403 and nobody can sign in: the error page says the App cannot ask GitHub about membership |

Leave the other organization permissions and every **Account permission** at "No access". Under **Subscribe to events**, tick nothing: repository events reach Lore through the webhook it creates on each repository, and the App webhook delivers the App's own installation events.

Agents get no credential of their own. For each run Lore gives the agent a short-lived token of this App's installation, for the one repository it works in and narrowed to Contents, Issues, Pull requests and Workflows. An agent never holds the Secrets, Webhooks or Checks permission.

To change a permission later, edit it on the App and save. GitHub then asks the organization to accept the change: an owner opens **Organization settings → GitHub Apps → Configure** on the App and approves the request. Until then the installation keeps the old permissions. An installation made before Actions became Read and write must accept that change the same way; until it does, onboarding cannot start the first ingestion and says so.

Re-onboarding (`POST /api/onboard` with `reonboard: true`, or "Update setup" in the web UI) rewrites the secret and the variable and starts the ingestion again.

Who can onboard: a person with write access to a repository can onboard it for the first time. The App, not the person, then sets the webhook, the variables and the secret, which is why the App needs the permissions above. Once the repository's onboarding pull request has merged, onboarding it again ("Update setup") needs an administrator of the repository.

Then:

1. **Create the App.** Its settings page shows the **App ID**.
2. **Generate a private key** (on the same page, under "Private keys"). GitHub downloads a `.pem` file. It is shown once.
3. **Install the App** on the organization ("Install App" in the left menu), on all repositories or on the ones Lore should work in. For several organizations, install it on every organization you list in `global.github.orgs`: an owner of each organization installs the App there from its public page (`https://github.com/apps/<slug>`) and so approves its permissions for that organization. An organization that is listed and has no installation yet is shown as not connected, and Lore does nothing there until the App is installed.
4. **Read the installation ID.** Only an install for one organization needs it; with several organizations skip this step, because Lore finds each organization's installation itself. After installing, GitHub sends the browser to the Setup URL with `?installation_id=<number>` in the address. Before Lore is installed that page does not load, which is expected; the number is the installation ID. You can also read it later: **Organization settings → GitHub Apps → Configure** on the App opens `…/settings/installations/<number>`.

What you now have, and where it goes in `my-values.yaml`:

| Value | Key in the values file |
| ----- | ---------------------- |
| App ID | `secrets.githubApp.appId` |
| The whole `.pem` file | `secrets.githubApp.privateKey` |
| Installation ID | `secrets.githubApp.installationId`. Needed on an install for one organization; the check before an upgrade fails and lore-api does not start without it there |
| Slug | `lore-platform.lore-ui.env.GITHUB_APP_SLUG` |
| Organization name | `global.github.org`, the main organization. The chart gives it to lore-api and the stations as `GITHUB_ORG` |
| Several organizations (optional) | `global.github.orgs`, a YAML list of every GitHub organization login the install serves, set beside `global.github.org` and containing it. The chart gives it to lore-api and the stations as `GITHUB_ORGS`, a comma-separated list. `secrets.githubApp.installationId` may then be left out, and the Secrets the install writes carry no `installation-id` key. The check before an upgrade then reads the App's installations from GitHub and checks each listed organization's installation; a listed organization that is not connected yet is a warning |

The two IDs are numbers. Write them with or without quotes.

`global.github` is the one place for the organizations: lore-api and the stations both read them, and an install where the two disagree acts for an organization through the wrong installation. The install stops, naming both settings, when `global.github.orgs` is set and does not contain `global.github.org`; letter case does not matter.

An install made before `global.github` existed set `GITHUB_ORG` (and `GITHUB_ORGS`) under `lore-platform.lore-api.env`. That still works for lore-api while `global.github` sets neither value, but the stations never see it. Move both to `global.github` and delete the `env` entries. Once `global.github` is used, the organizations are set there only: an `env` list left behind while `global.github.orgs` is unset stops the render, naming the chart, the entry and its value. Where both places are set, the two must agree; the chart refuses to render when they differ, naming both settings and both values. When they agree, lore-api and the stations all get the value as `global.github` writes it, letter case kept.

### Checklist: settings Lore cannot read back

lore-api cannot read these App settings back from GitHub, so a wrong one shows up only when someone tries to sign in. Check each one on the App's settings page before switching the new mode on:

- [ ] **Callback URL** is `https://<api host>/api/auth/callback`.
- [ ] **Client ID** is the App's client ID (it starts with `Iv`), not the App ID, and is set as `secrets.githubApp.clientId`.
- [ ] **Client secret** is generated under **Client secrets** and set as `secrets.githubApp.clientSecret`.
- [ ] **Expire user authorization tokens** is on.
- [ ] **Webhook URL** is `https://<api host>/api/webhook/github-app`.
- [ ] **Webhook secret** is the App webhook's signing secret, the same value as `webhook-secret` in `github-app-credentials`.
- [ ] **Members (read)**, the organization permission, is granted: an organization owner must approve it, or the App cannot verify organization membership at sign-in.

## 2. Sign in through the App

People sign in to the web UI through the App's own OAuth client, not through a separate OAuth App. On the App's settings page, under **Client secrets**, **Generate a new client secret**. It is shown once.

| Value | Key in the values file |
| ----- | ---------------------- |
| Client ID (starts with `Iv`, not the App ID) | `secrets.githubApp.clientId` |
| Client secret | `secrets.githubApp.clientSecret` |
| A 64-hex-character key (`openssl rand -hex 32`) | `secrets.userTokenEncryptionKey`. Left empty, the chart generates one. It encrypts the GitHub token kept per session; changing it signs everybody out |

Only members of the organization named in `global.github.org` (`GITHUB_ORG`), or of one in the `global.github.orgs` list (`GITHUB_ORGS`), can sign in. A person signs in with the App's permissions on the repositories they can open themselves; GitHub, not Lore, decides which those are.

Lore needs one GitHub App, plus the reviewer App below once it opens pull requests of its own. It needs no separate OAuth App.

Earlier releases asked for a separate OAuth App as well (`secrets.githubOAuth`, Secret `lore-github-oauth`). Nothing reads it: no release from 1.2.0 on signs anyone in through it. If you made one, you can delete it on GitHub, under your organization's **Settings → Developer settings → OAuth Apps**.

From release 2.2.0 on, the chart and lore-api no longer ask for `secrets.githubOAuth` or the Secret `lore-github-oauth`. After the upgrade to 2.2.0 you can remove the values and delete the Secret; an upgrade never deletes the Secret for you. Keep the Secret, with any non-empty text in `client-id` and `client-secret`, for as long as you might roll back to release 2.1.0 or older: those releases do not install or start without it, although they do not use what it holds.

## 3. The reviewer App

Lore opens pull requests itself: the implementation loop, onboarding and spec upkeep each open one as Lore's App. GitHub refuses an approval or a request for changes from the account that opened a pull request, so a second App, `lore-reviewer`, reviews and approves them:

- **Code review.** On a pull request Lore opened, the review is posted as `lore-reviewer`, with a comment on each changed line it is about. Without the App, GitHub refuses a review that requests changes from Lore's App, so Lore posts it as a comment-only review holding every finding in its body, with nothing on the changed lines. The verdict is on the `lore/code-review` check either way.
- **Auto-merge.** The auto-merge loop approves pull requests as `lore-reviewer` where it is installed, people's and Lore's own. Without the App, Lore's own App approves people's pull requests, and Lore's own wait for a person's approval where the base branch's rule asks for one; where no rule asks for an approval, the loop merges them without one.

An install that never runs a line which opens pull requests, such as the implementation loop, can leave it out.

Create it like the App in section 1, named `lore-reviewer`, with the webhook off, no events, and these repository permissions:

| Permission | Access |
| ---------- | ------ |
| Checks | Read-only |
| Contents | Read-only |
| Metadata | Read-only |
| Pull requests | Read and write |

Install it on the same repositories. Its three values go into a Secret named `lore-reviewer-app` in the `lore-stations` namespace, with the keys `app-id`, `private-key` and `installation-id`.

## GitHub Enterprise Server

A self-hosted GitHub Enterprise Server (3.11 or newer) works with one change: set `GITHUB_HOST` to its bare host name, for example `ghe.example.com`, in the `lore-api`, `lore-ui` and `lore-stations` `env:` blocks. Everything above then happens on that instance: create the GitHub App in the Server's own organization settings, not on github.com, and use the Server's URLs in the checks below. Lore reaches its API at `https://<host>/api/v3` and sends sign-in to `https://<host>/login/oauth/authorize`. What else the Server needs:

- The instance must be GitHub Enterprise Server 3.11 or newer, because Lore reads branch rules through `rules/branches`. No Server instance has run it yet.
- Agents must reach the Server. When it has a private address, allow it in `floor.agentNetworkPolicy.extraEgress` (the commented example in `deploy/install/values.yaml`).
- The onboarded workflows use `actions/checkout@v4` and `actions/github-script@v7`, so the instance needs GitHub Connect enabled or those actions synced to it.
- The Actions runners must reach the Lore API URL, and the Server must reach the API host to deliver webhooks.

Enterprise Cloud on github.com is github.com, so nothing changes. Enterprise Cloud with data residency (`<name>.ghe.com`) works the same way with `GITHUB_HOST` set to `<name>.ghe.com`, except that Lore reaches its API at `https://api.<name>.ghe.com` with no `/api/v3`. The identity tokens its Actions runs send Lore are issued by `https://token.actions.<name>.ghe.com`, which the `lore-api` pod must be able to reach.

## After the install

Webhooks need no setup. When a repository is onboarded, Lore creates its webhook as the App, in the first step of the onboarding run, pointed at `https://<api host>/api/webhook/github` and signed with the Secret `lore-webhook-secret`. GitHub must be able to reach the API host. If the App may not manage webhooks, create the hook by hand:

```bash
gh api repos/<org>/<repo>/hooks --method POST --input - <<'JSON'
{
  "name": "web",
  "active": true,
  "events": ["issues", "pull_request", "pull_request_review", "pull_request_review_comment",
             "issue_comment", "repository", "push", "release", "create", "check_suite"],
  "config": { "url": "https://<api host>/api/webhook/github", "content_type": "json", "secret": "<webhook secret>" }
}
JSON
```

The repository webhook already subscribes to `pull_request`, so the `lore_review_response_seconds` metric needs no new subscription: Lore reads the `review_requested` action of `pull_request` to learn when a review was requested.

The secret must equal the value of `lore-webhook-secret` in the `lore-api` namespace, or every delivery is refused with `401`. Read it with `kubectl -n lore-api get secret lore-webhook-secret -o jsonpath='{.data.secret}' | base64 -d` and paste it in without echoing it.

The loop's lead-time metric (`lore_ticket_lead_time_seconds`) is recorded when a loop pull request merges: the `pull_request` webhook event triggers it and Lore reads the issue's event history through the API, so no new webhook subscription is needed and the Issues permission this page already lists covers it.

Check that GitHub and Lore agree:

| Check | How | Good result |
| ----- | --- | ----------- |
| Sign-in works | open `https://<ui host>` and sign in | you land in the UI. A person outside `<org>` is refused |
| Lore sees the App | **Settings → GitHub** in the UI | the organization is listed as connected |
| A repository's webhook exists | onboard a repository, then `gh api repos/<org>/<repo>/hooks --jq '.[].config.url'` | the `/api/webhook/github` URL |

Lore reads these actions of the subscribed events for `lore_human_interventions_total`, so no new subscription is needed: `issues.edited` and `issues.unlabeled` (removing `lore:blocked`), commit authors on `push`, and `pull_request.closed`. Actors whose login ends in `[bot]` never count.

To let Lore work in more repositories later, change the App's repository access on GitHub (**Organization settings → GitHub Apps → Configure**). Nothing changes in the cluster.
