---
title: Access and tokens
description: How people sign in, which tokens lore-api accepts, the scopes, how repository CI tokens rotate, and the rate and size limits of the API.
sidebar:
  order: 4
---

This page is for the person who runs a Lore install and decides who and what may call it. Every `/api/*` route of lore-api needs a bearer token, except the sign-in routes and the GitHub and Slack webhooks, which check their own signatures. This page lists the kinds of token, what each one may do, and the limits every caller meets.

## People sign in through GitHub

People sign in to the web UI with GitHub, through the Lore GitHub App's own OAuth client. lore-api runs the sign-in, checks that the person belongs to your GitHub organization, and mints a session token for them. The web UI keeps that token in an httpOnly cookie and holds no service token or OAuth secret of its own. How to set up the App is in [Create the GitHub App](/lore/install/github-app/). The design is [ADR-053](https://github.com/re-cinq/lore/blob/main/adrs/ADR-053-lore-api-is-the-identity-provider.md).

- A session lasts the organization setting **Sign-in session**: 8 hours by default, or 1 day, 7 days or 30 days. See [Settings](/lore/run/settings/#the-organizations-settings-page).
- Every member of the organization gets the `admin` scope. What a person may see and change in a repository is decided by GitHub: a route about one repository asks GitHub whether the person has the read, write, maintain or admin permission on it that the route needs.
- Someone with the maintain role switches and resumes loops, auto-merge included, changes everyday settings and sets agent secrets. The public mirror, the base image, agent definitions and **Update setup** need the admin role.
- Someone removed from the GitHub organization keeps access until their session ends.
- When a session ends, the web UI shows "Your session has ended" with the way back to sign in.

## The kinds of token

| Token | Format | What it may do | Where it comes from |
| --- | --- | --- | --- |
| A person's session | `lore_` and 64 hex characters | `admin` scope, limited per repository by the person's GitHub permission | minted at sign-in |
| A client token | `lore_` and 64 hex characters | the scopes it was minted with | minted by an admin at `/api/tokens` |
| A repository's CI token | `lore_` and 64 hex characters | what the repository's own CI needs, for that repository only | minted at onboarding, see [Repository CI tokens](#repository-ci-tokens) |
| The stations token | the install's Secret `lore-station-token` | only the routes the stations service calls | written by the install chart |
| The gateway token | the install's Secret `lore-gateway-token` | only the MCP gateway's skill catalogue read and its version report | written by the install chart |
| An emergency token | `lore_` and 64 hex characters | `admin`, expiring after 4 hours by default and at most 24 | minted from inside the cluster, see [Get back in without an admin token](#get-back-in-without-an-admin-token) |
| The shared token `LORE_INGEST_TOKEN` | any string | full access, with no person attached | only when the install's values name its Secret |

lore-api stores only the SHA-256 hash of a token it mints. The token itself is shown once, when it is minted.

## Scopes

| Scope | Allows |
| --- | --- |
| `read` | the routes that read, such as context, memory, runs and issues |
| `write` | the routes that write, such as memory, issues and comments |
| `task` | the routes that act on work: cancel a run, run a station again, start a review |
| `webhook` | a valid scope that no route asks for. The GitHub and Slack webhooks check their own signatures |
| `admin` | everything, including tokens, settings and loops. A token with `admin` passes every scope check |

A service or script of your own calls the API through `@re-cinq/lore-sdk`, the typed client on npm. Give its token the smallest set of scopes its calls need. [Install and authenticate](/lore/sdk/install/#the-scope-each-call-needs) lists the scope of each call.

## Manage client tokens

Client tokens are managed at `/api/tokens` with a token that has the `admin` scope.

| Request | What it does |
| --- | --- |
| `GET /api/tokens?limit=20&offset=0` | lists the active tokens: id, name, scopes, who made it, expiry, last use and creation time. It never returns a token or its hash |
| `POST /api/tokens` with `{"name": "...", "scopes": ["read"], "expires_in_days": 30}` | mints a token and answers `201` with it, once. `name` is required. Without `scopes` the token gets `read`, and an unknown scope is dropped. Without `expires_in_days` it never expires |
| `POST /api/tokens` with `{"action": "revoke", "token_id": "..."}` | revokes a token at once. A revoked person's session ends |

```bash
curl -X POST https://<api host>/api/tokens \
  -H "Authorization: Bearer $LORE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "ci-reports", "scopes": ["read", "write"], "expires_in_days": 90}'
```

A token minted by a signed-in person records that person as its maker. The route refuses to mint a stations token or an emergency token (`400`): those belong to the install, not to a person.

## Repository CI tokens

Each onboarded repository's CI posts to lore-api. How it signs in depends on the install:

| Mode | When | How the CI signs in |
| --- | --- | --- |
| `identity` | `LORE_CI_IDENTITY_TOKENS` is `true`, or it is unset on github.com | GitHub's OpenID Connect token for the workflow run. The repository holds no Lore secret |
| `token` | `LORE_CI_IDENTITY_TOKENS` is `false` | a CI token of the repository's own, which onboarding writes into the repository's `LORE_INGEST_TOKEN` secret |

On GitHub Enterprise Server (with `GITHUB_HOST` set), `LORE_CI_IDENTITY_TOKENS` must be set to `true` or `false`. lore-api does not start otherwise.

A CI token works only for its own repository. On an install in `token` mode, minting a new one does not revoke the older ones at once, because GitHub may not have stored the new secret yet. Instead, the first time a newer token authenticates, Lore revokes that repository's older CI tokens that were minted more than 24 hours earlier and have not been used for 24 hours. A token minted at a person's request revokes the tokens handed to people before it, and its use revokes nothing.

## Get back in without an admin token

If no admin token is left, mint an emergency token from inside the cluster:

```bash
kubectl exec -n lore-api deploy/lore-api -- node dist/work/tokens/mint-emergency-token.js --operator <your name> --hours 2
```

It prints an `admin` token that names you as its maker, and the audit log records the mint. Without `--hours` it expires after 4 hours. It cannot be given more than 24.

## Limits every caller meets

| Limit | Value |
| --- | --- |
| Webhook routes (`/api/webhook/...`) | 30 requests a minute |
| Task routes (`/api/task`, `/api/tasks...`) | 60 requests a minute |
| A person's web session, on other routes | 600 requests a minute |
| Every other route | 200 requests a minute |
| Request body | 1 MB for a JSON body. Routes that take a document or a CI ingest allow more |

Each limit counts per caller over a sliding minute, and a caller over it gets `429`. `/healthz` and GitHub's deliveries to `/api/webhook/github` are never limited, because GitHub does not retry a refused delivery.
