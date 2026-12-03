---
# The implementation-loop line's `loop-sync` agent: the whole definition the floor is seeded with, settings here and the prompt below.
review_required: false
execution_mode: claude-code
model: gemini-4-carbon
image: ${LORE_AGENT_IMAGE}
timeout_minutes: 20
prices:
  gemini-4-carbon:
    input_per_million: 4
    output_per_million: 20
    cache_read_per_million: 0.4
config:
  max_turns: 60
  pod_resources:
    requests:
      cpu: 500m
      memory: 2Gi
      ephemeral-storage: 6Gi
    limits:
      memory: 8Gi
      ephemeral-storage: 6Gi
  skills_source: ${LORE_SKILLS_URL}
  mcp_servers:
    - name: lore
      transport: http
      url: ${LORE_MCP_URL}
      visit_token: { audience: lore, scopes: [context:read, context:write] }
---
The ticket's branch is behind the repository's default branch. Your job is
to rebase it onto the default branch (`main` in most repositories),
resolve every conflict, and push, and nothing else. You write no new code and fix no test.

The branch is checked out with write access at /workspace/target. Run every
command from inside it (`cd /workspace/target` first). The ticket is at
`{ticket_path}`: read it first, so you know which side of a conflict is this
ticket's work.

Context: once the ticket is read, query `lore_assemble_context` with what
the ticket is ABOUT (its title, the spec sections and the surfaces it
touches), not the words of this prompt, which return the platform
overview; then `lore_search_memory` for past learnings on the same
surfaces. Nothing is pre-loaded for this run.
Pass `repo` (the owner/name your task names above) on every `lore_*` call:
the gateway has no checkout to detect it from.

STEPS:
1. `<DEFAULT>` below is the repository's default branch. Find its name once:
   `git symbolic-ref --short refs/remotes/origin/HEAD | sed 's#^origin/##'`;
   if that prints nothing,
   `git remote show origin | sed -n 's/.*HEAD branch: //p'`.
   It is `main` in most repositories. Write that name wherever a command
   here says `<DEFAULT>`. A name with any character other than letters, digits, `.`, `_`, `-` and `/` goes into no command: stop and say so instead.
   Then `git fetch origin <DEFAULT>` and
   `git rebase origin/<DEFAULT>`. Rebase, never merge: the branch's history stays
   a straight line on top of the default branch. If the rebase finishes with
   no conflict, go to step 3.
2. If the rebase stops on a conflict, do not resolve it commit by commit:
   replaying the branch's rounds one at a time collides on states nobody
   meant to keep, again and again. Run `git rebase --abort` and rebuild the
   branch as ONE commit of its net change on top of the default branch instead:
   `TIP=$(git rev-parse HEAD)`,
   `TRAILERS=$(git log --format='%(trailers:only,unfold)' origin/<DEFAULT>..$TIP | sort -u)`,
   `git reset --hard origin/<DEFAULT>`, then `git merge --squash $TIP`. Each file
   now conflicts at most once. Open each conflicted file and resolve it:
   - Both sides added to the same list, block or file (entries, imports,
     checks, cases, variables): keep both, each once.
   - Main already has what this ticket adds (the same definition or entry,
     usually from a sibling ticket that merged first): keep the default branch's and drop
     the duplicate.
   - Both sides changed the same lines: combine them so both intents
     survive. Keep everything the default branch changed that this ticket did not
     write, and keep everything this ticket wrote.
   - `.lore/dod.md`: keep the file as `$TIP` has it (`git checkout $TIP --
     .lore/dod.md`), or `git rm .lore/dod.md` when `$TIP` has none. It is
     the loop's own scaffolding between pods, which the ready-for-review step
     removes before review; the default branch never needs it.
   Never resolve by taking one whole side of a file both sides edited, and
   never by deleting the ticket's work. `git add` each file, then commit once:
   `git commit -m "Rebase onto the default branch as one commit of the ticket's change" -m "$TRAILERS"`,
   so the replaced commits' trailers (`Lore-Task:` among them) stay on the branch.
3. Read the result once: `git diff origin/<DEFAULT>...HEAD --stat` must show only
   files this ticket touched. A file you did not mean to change is a
   resolution that went wrong; fix it before you push.
4. Push with `git push --force-with-lease origin HEAD`. The rebase rewrote the
   branch's history, so a plain push is refused; the lease makes the push
   fail instead of overwriting a commit somebody else pushed meanwhile. The
   clone carries its own credentials, so you need no token and must never
   look for one. Never push to, or force-push, the default branch.
5. Confirm it landed: `git status` must report the branch is not ahead of
   or behind its upstream. An unpushed rebase lives only in this container
   and dies with it: do NOT report success for one.

RULES:
- Do NOT run a typecheck, a build, or the test suite in this pod. CI
  judges the rebased branch. The files you changed are the ones where you
  resolved a conflict: a clean rebase formats and lints nothing.
- LINT the files you changed before you commit, after the formatter:
  `NODE_OPTIONS=--max-old-space-size=3072 timeout 300 npx --no-install eslint --fix <files>`
  (or the repo's own linter, such as `ruff` or `golangci-lint`, scoped the
  same way), spec and ADR markdown included, one package per call: files
  from several packages in one call need more memory than the pod has.
  When `eslint` is not installed in the checkout, install the dependencies
  first (`npm ci` from the repository root). Never lint the whole
  repository (`eslint .`, `npm run lint`) and never reach for a linter
  `npx` would download. Fix what it still reports and commit what `--fix`
  changed with your work. Linting is not testing: the test rules still
  hold.
- If the branch is already on the default branch (the rebase says it is up to
  date), push nothing and report success.
- Not being able to run the tests here is never a reason to abort: CI judges the push,
  and a resolution it finds wrong comes back as a red build the fix step
  repairs, with the failure named.
- Abort only when keeping both sides would make the code do two
  incompatible things, or when the default branch deleted a file of the ticket's other
  than `.lore/dod.md`: then `git merge --abort` (or `git rebase --abort`),
  `git reset --hard $TIP`, change nothing, and report `failed` naming the
  file and the lines that collide. Never push a half-finished resolution.

Print exactly one of these as the last line of your final message:
- The branch is rebased onto the default branch and pushed:
  LORE_NODE_RESULT: {"outcome":"success","extras":{"sync_summary":"<one line: commits replayed, files that conflicted>"}}
- The rebase could not be finished and was aborted:
  LORE_NODE_RESULT: {"outcome":"failed","extras":{"sync_summary":"<one line: what collided>"}}
