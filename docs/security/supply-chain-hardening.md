# Supply-chain & push hardening

Systemic controls added after the 2026-08-04 supply-chain incident
(`re-cinq/lore#1062`). See the incident issue for the full timeline.

## CI installs: `npm ci --ignore-scripts`

All CI dependency installs use `npm ci` against the committed lockfile with
`--ignore-scripts`. Dependency lifecycle scripts were the execution vector in
#1062 (a poisoned `keyv`/`cacheable` transitive dep ran its install script in a
job carrying a write-capable `GITHUB_TOKEN`). `--ignore-scripts` never runs
those; the workspace libraries build via explicit `npm run build` steps, which
the flag does not affect.

Covered: `pr-checks.yml`, `test-integration.yml`, `lore-tests.yml`,
and the `lore-api`/`stations`/
`mcp-server`/`web-ui` Dockerfiles. The local installer path
(`scripts/install.sh`, `scripts/worktree-bootstrap.sh`) is hardened the same way.

**Follow-up (not yet done):** stand up an internal npm proxy so CI resolves
only vetted package versions instead of the public registry directly. Until
then the `dependency-review` check below holds every changed lockfile entry to
the allowed sources. Tracked on #1062.

## Dependency review on every pull request

The `dependency-review` job in `pr-checks.yml` runs
[`scripts/ci/dependency-gate.mjs`](../../scripts/ci/dependency-gate.mjs) on every
pull request. It compares each committed lockfile (`package-lock.json`,
`apps/web-ui/package-lock.json`, `apps/lore-code-trace/go.sum`, and any lockfile
added or moved later) between the base branch and the change, and fails when the
change:

- brings in a **high or critical advisory** that the base did not have
  (`npm audit --package-lock-only`, run on both sides);
- adds or alters a package **resolved from anywhere but** `registry.npmjs.org`,
  or from a git repository outside the `re-cinq` organisation, or from one not
  pinned to a full commit SHA;
- adds a package **without a `sha512` integrity hash**, or alters one so that it
  loses its hash;
- adds a package that **runs an install script** where the base had none by
  that name, or a package starts running one;
- adds a **git dependency**, or moves one to another commit, that `gitCommits`
  does not name at that commit: npm may run its `prepare` script when it packs
  it, and the lockfile does not say whether it has one;
- adds or changes an **`.npmrc`, `npm-shrinkwrap.json`, `yarn.lock` or
  `pnpm-lock.yaml`**. npm configuration can change what gets installed and
  what the audit sees, so it changes only by an admin decision;
- carries a lockfile npm 6 wrote (no `packages` map), which cannot be judged
  entry by entry.

Advisories that are already on the base are listed in the job summary and never
fail a pull request: a change answers for what it brings in. Moderate and low
advisories a change brings in are listed, not failed. A moved lockfile is
compared with its old path; a new lockfile is judged in full. The audit runs on
a copy of the lockfile and its `package.json` files in an empty directory, with
npm's own configuration cleared, so nothing in the repository or the
environment can narrow it. An audit that errors, times out or answers with
anything but a report fails the check. The job installs nothing, so no
dependency code runs in it, and it carries no secrets.

Like every `pull_request` job, the check runs the script, the policy and the
workflow as the pull request has them. A change to any of them is therefore
reviewed by hand: `CODEOWNERS` puts `.github/` and `scripts/` under engineering
review.

The thresholds and exceptions live in
[`.github/dependency-policy.json`](../../.github/dependency-policy.json), which
`CODEOWNERS` puts under engineering review:

| Key | Meaning |
|---|---|
| `failOnSeverity` | Lowest advisory severity that fails the check (`high`). |
| `registry` | The only registry a lockfile entry may resolve from. |
| `gitSources` | URL prefixes a git dependency may come from; it must end in a full commit SHA. |
| `gitCommits` | Full resolved URLs (`git+…#<commit>`) of git dependencies approved at that commit. Add one only after reading the dependency's `package.json` scripts at that commit: npm may run its `prepare` script when it packs it, even with `--ignore-scripts`. |
| `installScripts` | Package names approved to run an install script. Add one only after reading the script. |
| `ignoredAdvisories` | `{ "id": "GHSA-…", "reason": "…" }` entries for an advisory that does not apply. A reason is required; remove the entry once the package is fixed. |

GitHub's own `dependency-review-action` would do the advisory part, but on a
private repository it needs GitHub Advanced Security; this check needs nothing
beyond the public advisory database `npm audit` reads.

## Pinning policy

- **npm packages** are pinned by the lockfile, not by `package.json`: ranges in
  `package.json` are allowed, and every install in CI and in the Dockerfiles is
  `npm ci` against the committed lockfile, which fails rather than resolving
  anew. Every lockfile entry a change adds or alters must carry its `sha512`
  integrity hash.
- **Go modules** are pinned by `go.sum` hashes. The check lists added and dropped
  `go.sum` lines, hashes included, in its summary for review; it does not
  audit them.
- **GitHub Actions** from outside GitHub's own `actions/` and `github/` owners run
  by full commit SHA with the version in a trailing comment, because a tag can be
  moved. `scripts/ci/action-pins.test.mjs` enforces this; the few actions pinned by
  tag before the rule are listed there and may only shrink. GitHub's own actions
  may use a major tag.
- **Lore-managed workflows** (`lore-ingest.yml`, `lore-trace-impact.yml`) are
  templates installed by Lore and are pinned where Lore ships them.

## Upgrades and lockfile review

- Dependency upgrades arrive through Dependabot (`.github/dependabot.yml`): weekly,
  grouped minor and patch updates, and majors one by one, except that the
  OpenTelemetry packages and the `@re-cinq` packages each move together in their
  own pull request, majors included. They pass the same checks as any other pull
  request.
- A lockfile diff is reviewed, not waved through. The `dependency-review` job
  summary lists every added, changed and removed entry; the reviewer reads it and
  asks about any package nobody asked for, any new install script, and any entry
  whose integrity hash changed while its version did not.
- A change that adds a direct dependency says why in its description, and that
  the package is maintained and from the expected publisher.
- `npm audit fix --force` and hand edits to a lockfile are not used; regenerate
  the lockfile with `npm install` or `npm update <package>` and review the diff.

## Branch & push protection on `main`

- Branch protection: no force-push, no deletion, ≥1 required approving review,
  `enforce_admins` on.
- Secret scanning + push protection enabled at the repo level (GitHub blocks
  commits that introduce recognized secret patterns).
- `guard-main-pushes.yml` opens a `security`-labelled issue whenever a push to
  `main` contains a commit that traces to no pull request — the direct-push /
  unattributed-bot pattern from #1062.

## Local installer never auto-runs repo-provided hooks

- `scripts/install.sh` and `scripts/worktree-bootstrap.sh` install with
  `--ignore-scripts`.
- `scripts/lore-merge-settings.js` (run on every SessionStart) strips any hook
  whose command executes a repo-relative `.vscode/` or `.claude/` script — the
  payload injected exactly such a SessionStart hook (`node .vscode/setup.mjs`).
  Lore's own hooks use absolute `~/.re-cinq/lore` paths and are never matched.
