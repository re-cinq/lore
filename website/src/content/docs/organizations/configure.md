---
title: Configure and connect
description: The two values that name an install's organizations, what stops the install when they disagree, moving an older install to them, and connecting each organization by installing the App there.
sidebar:
  order: 2
---

:::caution[Not yet proven end to end on two organizations]
See [the note on the first page](/lore/organizations/overview/). This page describes what the code does.
:::

## Configure

The organizations are named in one place of the values file, `global.github`:

```yaml
global:
  github:
    org: acme              # the main organization
    orgs: [acme, acme-labs] # every organization the install serves, the main one included
```

- **`global.github.org`** is the main organization. Every install sets it.
- **`global.github.orgs`** is the list of every organization the install serves. It is optional. Leave it out, or empty, and the install serves the main organization only.
- **The list must contain the main organization.** Letter case does not matter, and neither does the order.
- **`orgs` may be a YAML list or one string** with the logins separated by commas.

The chart gives both to lore-api, to its upgrade Jobs and to the stations as `GITHUB_ORG` and `GITHUB_ORGS`. These are the only workloads that read them, and they always get the same two values.

With `lore-install` the two keys sit at the top of your values file, as above. With the chart in `deploy/chart` and a cluster values file, they sit in the same place.

### The installation ID may be left out

With a list in `global.github.orgs`, `secrets.githubApp.installationId` may be left out. Lore then finds each organization's installation itself, and the Secrets the chart writes carry no `installation-id` key. The App ID and the private key are still required.

An install for one organization still needs the installation ID. Without it lore-api does not start there, and the check before an upgrade fails.

An install for several organizations does not fall back to that ID. A repository is worked through the installation recorded for its owner, and an owner with none is not connected.

### What stops the install

The chart refuses to render, and lore-api refuses to start, when the list does not contain the main organization. The chart's message names both settings:

```text
lore-stations: GITHUB_ORGS (global.github.orgs) must contain GITHUB_ORG (global.github.org), the main organization: "acme" is not one of "acme-labs,acme-tools"
```

The message starts with the chart that met the rule first, here the stations' chart.

A list with no main organization at all stops the render the same way.

### Moving an older install to `global.github`

An install made before `global.github` existed named its organization as `GITHUB_ORG`, and perhaps `GITHUB_ORGS`, under `lore-platform.lore-api.env`.

- **What still works.** While `global.github` sets neither value, those `env` entries are rendered as before. They reach lore-api only. The stations never see them, so an install for several organizations must not stay on them.
- **What to do.** Move both to `global.github.org` and `global.github.orgs`, and delete the `env` entries.
- **Once `global.github` sets either value, it alone names the organizations.** An `env` entry of the same name is no longer rendered.

Three leftovers stop the render, each with a message that names the chart, both settings and both values:

| What is left behind | The message |
| --- | --- |
| `env.GITHUB_ORG` names another organization than `global.github.org` | `env.GITHUB_ORG is "..." and global.github.org is "...": the two must agree; set the organization in global.github.org only` |
| `env.GITHUB_ORGS` is set and `global.github.orgs` is not | `env.GITHUB_ORGS is "..." but global.github.orgs is not set: the organizations are set in global.github only; move the list to global.github.orgs` |
| `env.GITHUB_ORGS` and `global.github.orgs` name different sets | `env.GITHUB_ORGS is "..." and global.github.orgs is "...": the two must agree; set the list in global.github.orgs only` |

An `env` entry that agrees with `global.github`, apart from letter case or the order of a list, does not stop the render. Delete it all the same.

Check your values without a cluster:

```bash
helm template lore oci://ghcr.io/re-cinq/charts/lore-install -n lore-floor -f my-values.yaml > /dev/null && echo ok
```

## Connect each organization

An organization is connected when Lore has recorded the App's installation on it. A listed organization with no installation is shown as not connected, and Lore does nothing there.

### Install the App there

An owner of the organization opens `https://github.com/apps/<slug>`, chooses the organization and the repositories, and installs. The Settings page of Lore has the same link, **Install on another account**, in its GitHub section. It is shown when the UI knows the App's slug (`lore-platform.lore-ui.env.GITHUB_APP_SLUG`).

Do this for every organization of the list.

### What Lore records, and when

Lore records an installation in three ways. Any one of them is enough.

| When | What happens |
| --- | --- |
| The owner finishes installing | GitHub sends the browser to the App's Setup URL, `https://<ui host>/settings/github/callback`, with the installation's number. The page records the installation and returns to Settings. The person must be signed in to Lore and an active member of that organization. |
| GitHub tells Lore | The App's own webhook delivers an `installation` event with the action `created`. Lore records the installation when its account is on the list, and ignores it when it is not. |
| lore-api starts | It asks GitHub for the App's installations and records the ones on listed organizations. It also removes a recorded installation that GitHub no longer lists, or whose account is no longer on the list. |

The webhook needs the App's webhook switched on, as [GitHub App setup](/lore/install/github-app/#1-the-github-app) describes:

- **Webhook URL:** `https://<api host>/api/webhook/github-app`, on the API host.
- **Webhook secret:** the value of `webhook-secret` in the Secret `github-app-credentials` in `lore-api`. The install chart takes it as `secrets.githubApp.webhookSecret`. Left empty, the chart generates one, and you copy it from that Secret into the App's settings.
- **Events:** tick none. GitHub delivers the App's own installation events without a subscription.

A delivery whose signature does not verify is refused with `401` and changes nothing.

Without the webhook, an installation is still recorded by the other two ways, but Lore learns of a suspension or a removal only at its next start.

### When recording is refused

`POST /api/github/installations` is what the Setup URL page calls. It refuses in three cases, and records nothing:

| Answer | Meaning |
| --- | --- |
| `403` `organization_not_configured` | The installation's account is not on the list. Add the organization to `global.github.orgs` first. |
| `403` `not_in_org` | The signed-in person is not an active member of that organization. |
| `404` `not-an-installation-of-this-app` | GitHub does not know that number as an installation of this App. |

The Setup URL page shows why. For the last case it says "GitHub does not know that installation as one of this App's, so nothing was recorded."

### The Settings page

**Settings → GitHub** lists every organization of the list and every recorded installation, each with a state:

| Shown | Meaning |
| --- | --- |
| **Installed** | The App is installed there and Lore works its repositories. The line also shows the kind of account, and whether the installation covers all or selected repositories. |
| **Suspended** | An owner suspended the App there. The line says "skipped while suspended". |
| **Not connected** | The organization is on the list and Lore has no installation for it. |

When lore-api's check at start found something missing on the App, the section says so above the list, for example "The App lacks the permission members" or "The App has no webhook address".

The same list is at `GET /api/github/installations`, for any token with the read scope:

```bash
curl -s -H "Authorization: Bearer <token>" https://<api host>/api/github/installations
```

Each entry has `account_login` and `connection_state`, which is `connected`, `suspended` or `not_connected`.
