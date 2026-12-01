---
title: Upgrade, checks and troubleshooting
description: What the check before an upgrade reports for an install with several organizations, what lore-api logs at start, how to verify after an upgrade, and a table of symptoms with their cause.
sidebar:
  order: 4
---

:::caution[Not yet proven end to end on two organizations]
See [the note on the first page](/lore/organizations/overview/). This page describes what the code does.
:::

## Upgrading to several organizations

1. Upgrade to release 2.1.0 or newer first, with your values as they are. Coming from release 1.3.0, follow [Upgrade from 1.3.0 to 2.2.0](/lore/upgrade/from-1-3-0-to-2-2-0/); from another release before 2.0.0, follow [Upgrade with Helm](/lore/upgrade/helm/).
2. Make the App installable on any account, and have an owner of each further organization install it. See [What it is, and before you start](/lore/organizations/overview/#before-you-start).
3. Add `global.github.orgs` to your values, with the main organization in it, and upgrade again. See [Configure](/lore/organizations/configure/#configure).
4. Verify, as below.

Steps 2 and 3 may be done in either order. Until both are done for an organization, it shows as not connected and its members cannot sign in.

## What the check before an upgrade reports

Every upgrade runs the Job `lore-api-upgrade-check` in the namespace `lore-api` before anything is replaced. With a list in `global.github.orgs` it asks GitHub, as the App, for the App's installations, and looks at each listed organization. It does not need the installation ID then.

A **problem** fails the upgrade before any change. A **warning** is printed and the upgrade goes on.

| Line the check prints | Kind | Meaning |
| --- | --- | --- |
| `[lore] GITHUB_ORGS must contain GITHUB_ORG (the primary organization)` | problem | The list does not contain the main organization. GitHub is not asked. |
| `[lore] <org>: installation lacks the Members (read) permission` | problem | The App's installation on that organization has not been granted Members (read). An owner there must accept the App's permissions. |
| `[lore] listing the App's installations failed with <status>` | problem | GitHub refused the list. Check the App ID and the private key. |
| `[lore] warning: <org> is listed in GITHUB_ORGS and the App is not installed there` | warning | The organization is listed and not connected. |
| `[lore] warning: <org>: the App's installation is suspended` | warning | An owner suspended the App there. |
| `[lore] warning: no listed organization (<orgs>) has an active installation` | warning | Nobody can sign in until the App is installed on one of them. |

For each listed organization with an active installation, the check also has GitHub mint a token for it and list one member. A refusal there is a problem that names the organization.

A request GitHub does not answer within 10 seconds is given up, and the check fails naming that request.

The check does not look at installations of the App on accounts that are not listed. Lore ignores those.

A Job that succeeded is removed, and its warnings with it. Read them while it runs:

```bash
kubectl -n lore-api logs -f job/lore-api-upgrade-check
```

A Job that failed stays. Read it with the same command without `-f`, fix the cause and upgrade again.

## What lore-api logs at start

At every start lore-api brings its recorded installations in line with what GitHub lists for the listed organizations. Its log says when something is off:

| Log line | Meaning |
| --- | --- |
| `[github-app] no allowlisted organization (<orgs>) has an active installation` | The App is installed on none of them, or all are suspended. lore-api starts all the same. |
| `[github-app] neither GITHUB_ORGS nor GITHUB_ORG names an organization: the recorded installations were left alone` | The values name no organization. Nothing was removed, so a mistyped list cannot remove every connection. |
| `[github-app] installation lacks required permission <name>` | The App is missing a permission. |
| `[github-app] App has no webhook URL configured` | The App's own webhook is off, so Lore will not hear of a suspension or a removal before its next start. |

lore-api refuses to start when the list does not contain the main organization, and names both `GITHUB_ORGS` and `GITHUB_ORG`.

## Verify after an upgrade

1. **The list.** Every listed organization should be `connected`:

   ```bash
   curl -s -H "Authorization: Bearer <token>" https://<api host>/api/github/installations
   ```

2. **The Settings page.** **Settings → GitHub** shows each organization as **Installed**.
3. **Sign-in.** A person who belongs only to the second organization signs in.
4. **Repositories.** That person sees repositories of the second organization at onboarding.
5. **A run.** Onboard one of them. The run clones, pushes and opens its pull request in that organization.

## Troubleshooting

| Symptom | Cause | What to do |
| --- | --- | --- |
| The App cannot be installed on the second organization: GitHub does not offer that organization | The App is limited to its own account, or the person is not an owner of the second organization | Set **Where can this GitHub App be installed?** to **Any account**. Have an owner of the second organization install it. |
| A member of the second organization is sent back with `not_in_org` | The organization is not in `global.github.orgs`, or the App is not installed there, or it is suspended there | Check **Settings → GitHub**. Add the organization to the list and upgrade, or install or unsuspend the App there. |
| Sign-in says the App cannot ask GitHub about membership | The installation on one organization lacks Members (read) | An owner of that organization accepts the App's permissions under **Organization settings → GitHub Apps → Configure**. |
| The Setup URL page says recording failed, with `organization_not_configured` | The App was installed on an account that is not on the list | Add the organization to `global.github.orgs` and upgrade. lore-api records the installation when it starts. |
| Repositories of one organization are missing at onboarding | The organization is not connected or is suspended, the installation covers selected repositories only, or the person cannot open them on GitHub | Check the organization's state in Settings, the repository selection of the installation on GitHub, and the person's access. Allow five minutes for the list to refresh. |
| Runs for one organization fail with no credential | The owner's installation is missing or suspended. The run's log names `organization_not_connected` or `installation_suspended` | Install or unsuspend the App on that organization. Work resumes by itself. |
| The pull requests Lore opened in one organization wait for approval | The reviewer App is not installed on that organization | Install the reviewer App there, on the same repositories. |
| The render stops and names both `env.GITHUB_ORG` and `global.github.org`, or both lists | The older `env` entries are still in the values and disagree with `global.github` | Delete `GITHUB_ORG` and `GITHUB_ORGS` under `lore-platform.lore-api.env`. See [Moving an older install](/lore/organizations/configure/#moving-an-older-install-to-globalgithub). |
| The render stops with "must contain GITHUB_ORG" | `global.github.orgs` does not contain `global.github.org` | Add the main organization to the list. |
| An organization disappeared from Settings after an upgrade | It is no longer in `global.github.orgs`, so lore-api removed its installation at start | Put it back in the list and upgrade. lore-api records it again at start. |
