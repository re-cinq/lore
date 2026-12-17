# Feature Specification: Repository Secrets

| Field     | Value                                                        |
|-----------|--------------------------------------------------------------|
| Feature   | Repository Secrets                                           |
| Status    | Shipped                                                      |
| Created   | 2026-12-17                                                   |
| Owner     | Platform Engineering                                         |
| Builds on | [specs/repo-packs](../repo-packs/spec.md)                    |

An agent file gives its agent secrets under `config.secrets`: environment variables read from keys of one Kubernetes Secret the floor keeps for the repository. Putting a value there took `kubectl`, the agents' namespace and a Secret name worked out with a hash, which the people who own a repository's tokens neither have nor should need. A person with admin on a repository now sets its secrets on the repository's Settings page.

Lore stores no value and answers none. It hands a value to the floor, which seals it for the cluster that will hold it; the floor's cluster agent writes it into the repository's Secret.

## FR-RS-1 — Listing a repository's secrets

- `GET /api/repos/{owner}/{repo}/secrets` answers the name of the repository's Secret and its keys, and never a value. ([validated by lists the repository's keys with the name of its Secret, and no value @7b98830c](../../apps/lore-api/src/transport/routes/repo-secrets/repo-secrets.test.ts#L82))
- The floor is asked for the repository under its git host, in lower case. ([validated by asks the floor for the repository under its git host and answers the Secret's name @7d81a9c0](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L50))
- Each key is listed once, in order, and reads `set` when its clusters hold it. ([validated by lists each key once, sorted, as set when every cluster holds it @64534434](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L57))
- A key on its way to a cluster reads `setting`, and one being removed reads `removing`. ([validated by shows a key on its way to a cluster as setting, and one being removed as removing @2948729d](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L70))
- A key one cluster could not take reads `failed` with that cluster's name and reason, whatever the other clusters hold. ([validated by shows a key one cluster could not take as failed with that cluster's reason, though another holds it @0befe731](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L88))
- `available` is false when no cluster can take a secret now. ([validated by says no secret can be set when no cluster is ready to take one @fe8d8555](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L109))
- An install with no floor, or with a floor from before it could set secrets, answers 503 `no_floor`. ([validated by answers 503 no_floor when the install has no floor @0fb5ca64](../../apps/lore-api/src/transport/routes/repo-secrets/repo-secrets.test.ts#L202), [validated by answers 503 no_floor when the floor is too old to have a secrets API @841927c7](../../apps/lore-api/src/transport/routes/repo-secrets/repo-secrets.test.ts#L185))

## FR-RS-2 — Setting and removing a key

- `PUT /api/repos/{owner}/{repo}/secrets/{key}` hands the key and the value to the floor and answers 202 with the clusters that could not take it now. ([validated by sets a key with 202, hands the value to the floor and records the change @a07f6c4f](../../apps/lore-api/src/transport/routes/repo-secrets/repo-secrets.test.ts#L98), [validated by hands the floor the key and the value, and answers the clusters it skipped @a49cd993](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L118))
- A key takes letters, digits, `-`, `_` and `.`; a value is 1 byte to 64 KiB; a body field the route does not know is refused. A refused set asks the floor nothing. ([validated by answers 400 to a set with $label and asks the floor nothing @28f6d8f8](../../apps/lore-api/src/transport/routes/repo-secrets/repo-secrets.test.ts#L151))
- When no cluster can take the secret, the route answers 409 with the floor's reason. ([validated by answers 409 with the floor's reason when no cluster can take the secret, and records nothing @b0636d0d](../../apps/lore-api/src/transport/routes/repo-secrets/repo-secrets.test.ts#L163))
- `DELETE /api/repos/{owner}/{repo}/secrets/{key}` removes the key from every cluster and answers 202. ([validated by removes a key with 202 and answers the clusters it could not reach @d9741441](../../apps/lore-api/src/transport/routes/repo-secrets/repo-secrets.test.ts#L113))

## FR-RS-3 — Who may, and what is kept

- The three routes need `admin` on the repository. ([validated by declares admin on the exact set of routes listed in the spec's Levels section and no others @d3c35647](../../apps/lore-api/src/transport/http/route-levels.acceptance.test.ts#L1452))
- A set is recorded in the audit log as `repo_secret_set` with the person, the key and the Secret's name, and nothing of the value. ([validated by records who set which key, and nothing of the value @732fe32e](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L131))
- A set the floor refuses is not recorded. ([validated by records nothing when the floor refuses the set @f48df4ef](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L161))
- A removal is recorded as `repo_secret_deleted`. ([validated by asks the floor to remove the key and records who asked @f73cf148](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L175))
- A change the floor took is answered even when its record cannot be written; the failure is logged with the key and never the value. ([validated by answers the set the floor took when its record cannot be written @5861ebc5](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L149), [validated by answers the removal the floor took when its record cannot be written @f9ca7b0b](../../apps/lore-api/src/work/repo-secrets/repo-secrets.test.ts#L193))

## FR-RS-4 — The Agent secrets card

- A repository's Settings page has an **Agent secrets** card, reached from the page's sub-navigation. ([validated by offers the Agent secrets card @aeaabbd9](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SettingsView.test.tsx#L34), [validated by links the sub-navigation to the six section cards @e19f9d92](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SettingsView.test.tsx#L93))
- The card lists each key with its state and a way to remove it, and shows no value. ([validated by lists each key with its state, and no value @45c27a76](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L69))
- A key whose removal was confirmed offers **Remove** again while the cluster has not finished or when the removal failed. ([validated by offers Remove again on a key whose confirmed removal has not finished @a01be596](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L212))
- A repository with no secret says so. ([validated by says no secret is set for a repository with none @b5b38bc6](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L90))
- When the secrets cannot be read, the card says why and offers no fields: only an admin of the repository may, and an install whose floor has no secrets API cannot. ([validated by shows why the secrets cannot be read, and offers no fields @75df0aac](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L98), [validated by says who may, or what is missing, for a $code @7d3b402b](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/repo-secrets-outcome.test.ts#L54), [validated by says the Lore API is not configured when it is not @a7d668fc](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/repo-secrets-outcome.test.ts#L60))
- A secret is typed as a key and a value and saved with **Save secret**; once saved, the key is listed and both fields are empty. ([validated by saves the typed key and value, lists the key and empties both fields @dd59f7d5](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L114), [validated by answers the listed secrets, with no skipped cluster, for a read @98fad811](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/repo-secrets-outcome.test.ts#L16))
- The value is typed into a password field that has no form name, so saving the settings never sends it. ([validated by types the value into a password field with no form name, so the settings form never carries it @73b4a4ef](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L164))
- **Save secret** stays disabled until the key is one a Secret takes and the value is not empty. ([validated by keeps Save secret disabled for $label @1a8435af](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L153))
- While a change is on its way to a cluster the card reads again by itself, until the key is set or gone. ([validated by reads again while a key is on its way, until it is set @bb8e1aef](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L129), [validated by is $expected for a key that is $state @e72b9920](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/repo-secrets-outcome.test.ts#L74))
- When a cluster could not take a saved secret, the card names it. ([validated by names the clusters that could not take a saved secret @f9c6f085](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L138), [validated by answers the clusters a change skipped with the secrets as they read after it @8507ad80](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/repo-secrets-outcome.test.ts#L24))
- When no cluster can take a secret, the card says so and **Save secret** stays disabled. ([validated by says no cluster can take a secret, and keeps Save secret disabled, when none is ready @060741e4](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L175))
- A key is removed only after a second click that confirms it. ([validated by removes a key only after the person confirms @ca3fd0b5](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L191))
- A refused save shows the reason and leaves the list as it was. ([validated by shows the reason a save was refused and keeps the key listed as it was @c8eaf051](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/SecretsCard.test.tsx#L231), [validated by answers a refused change's own reason @9e6cfd68](../../apps/web-ui/src/app/repos/[owner]/[repo]/settings/repo-secrets-outcome.test.ts#L32))
