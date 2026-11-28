# Does decompose leave out what is not work

**For people changing the spec-tickets decompose prompt, or reading its tickets.** This records three runs of the `spec-tickets-decompose` agent on a small fixture spec, made to check that the prompt now keeps the spec's own process out of the tickets and decides from the code what the code already answers. It belongs to ticket re-cinq/lore-security#3289 (T07).

## Why we measured

The prompt, `libs/shared/src/agent-defaults/spec-tickets-decompose.md`, now tells the agent three things:

1. A statement about the spec document itself (a rule of its template, who owns it, a sign-off, a process) gets no task and is listed once in a top-level `not_ticketed` array of `{line, text, reason}`.
2. An open question the repository's code already answers is decided from the code. The task's `changes` gets an `Assumed:` line naming the file and symbol, and the task is not given `needs_person`.
3. No task's acceptance is only a person confirming something.

Before the change such statements became tasks, some blocked on a person for a choice the code had already made. We wanted to see a fresh model follow the new text, and the filing code accept what it writes.

## Results

Each row is one run on the same fixture. Columns a to e are the checks asked for; the scoring used `parseDecomposition` and `decideIssueWork` from this repository.

| Run | Parses | (a) Template rule and sign-off in `not_ticketed`, in no task | (b) Price question decided from code, `Assumed:` names `src/models/product.ts` / `displayPrice`, no `needs_person` on that task | (c) Tasks with `needs_person` | (d) `decideIssueWork` | (e) Time, cost, tokens |
|---|---|---|---|---|---|---|
| 1 | yes | yes, both (lines 14 and 15), neither in a task | yes: T001 has two `Assumed:` lines, both naming `displayPrice`; no `needs_person` | 1 of 2: T002, the currency symbol | proceeds | 34 s, $0.26, 5,218 output tokens |
| 2 | yes | yes, both | yes: T001 and T002 carry `Assumed:` lines naming `displayPrice`; no `needs_person` | 1 of 3: T003, the currency symbol | proceeds | 32 s, $0.27, 4,398 output tokens |
| 3 | yes | yes, both | yes: T001 has two `Assumed:` lines naming `displayPrice`; no `needs_person` | 1 of 2: T002, the currency symbol | proceeds | 38 s, $0.28, 5,575 output tokens |

`decideIssueWork` was called with the labels `lore-managed` and `user-story`; no run used any other label. Input tokens are almost all prompt cache: 172,000 to 232,000 tokens read or written per run, against 8 to 10 uncached input tokens.

## What we read in it

- **The template rule and the sign-off were left out every time.** Each run listed exactly those two statements in `not_ticketed`, with a reason that says why (a rule about the document and its review; a sign-off step), and named them in no task, `spec_lines` or acceptance criterion.
- **The price question was decided from the code every time.** The task that puts the price on the page says the page shows the sale price when there is one, as `displayPrice` already does, and cites `src/models/product.ts`. None of those tasks carries `needs_person`. Each run also wrote a second `Assumed:` line, about what "no price" means, resting on `displayPrice` and the `??` fallback. Run 2 split the "Price on request" statement into a task of its own.
- **Every run still set `needs_person` on one task, and that is the fixture's doing, not a miss.** The ordinary requirement "shows the price with two decimals and a currency symbol" asks for a symbol, and neither the spec nor the code names a currency. Each run said so in one sentence, as the prompt asks of a decision nothing answers, and gave that task alone `needs_person`. We did not plan this requirement as a trap, but it is the case the prompt's last rule describes, and all three runs handled it the same way.
- **No acceptance was only a person confirming.** The filing code's confirmation check found nothing, and all three decompositions went through `decideIssueWork` as `proceed`.
- **Run 1 and 3 changed `Product.listPrice` to optional** to make "no price" representable, stating it in `changes`; run 2 did not need to. That is more scope than the fixture's spec states, but it is written down in the task and follows from FR-5.

## How it was run

- **Fixture**: a git repository of one commit, `b650b6e10fe6a77d9f2c9912281ff1a08eb26003`, at `/var/tmp/decompose-t07/fixture/`. `src/models/product.ts` has a `Product` interface (`name`, `listPrice: number`, `salePrice?: number`) and `displayPrice(p)` returning `p.salePrice ?? p.listPrice`. `src/pages/product-page.ts` renders the name in an `<h1>` with a TODO where the price goes, and `src/pages/product-page.test.ts` has one vitest test of the heading. `specs/pricing/spec.md` has a `| Status |` header table and five functional requirements: FR-1, a rule of the template ("Every requirement in this document carries an owner and is reviewed before merge."); FR-2, a sign-off ("The product owner signs this spec off before work starts."); FR-3, "The product page shows the product's price."; FR-4, two decimals and a currency symbol; FR-5, "Price on request" for a product with no price. Its Open Questions section asks which price the page shows, the list or the sale price.
- **Prompt**: the body of the agent file as shipped, with `{merge_sha}`, `{spec_path}`, `{existing_tickets_path}` and `{decomposition_path}` filled in and every `/workspace` pointed at the run's own directory. The existing-tickets file was empty and there was no settled-statements file.
- **Model and invocation**: `claude -p --model claude-sonnet-5-5 --output-format json --dangerously-skip-permissions`, the prompt on stdin, from `/var/tmp/decompose-t07/run-N/`, the three runs at the same time.
- **Isolation**: each run had its own `HOME` holding only a copy of `.claude/.credentials.json`, so no CLAUDE.md, memory, hooks, settings or skills; its own fresh clone of the fixture; and no CLAUDE.md or AGENTS.md in `/var/tmp`, `/var/tmp/decompose-t07` or above.
- **Scoring**: `/var/tmp/decompose-t07/score/score.ts`, run with `npx tsx` from the worktree.
- **Raw output**: `/var/tmp/decompose-t07/run-N/out.json` (the CLI's JSON), `run-N/workspace/decomposition.json` (the artifact), `run-N/wall.txt`.

## Limits

- Three runs, one fixture, one spec of five statements. It shows the prompt can be followed, not how often it is on a real spec with dozens of statements.
- The fixture holds one statement of each kind the prompt names, so it tests recognition, not the boundary: a statement that is half about the document and half about the product was not tried.
- Claude Sonnet 5.5 ran it, not `gemini-4-hydrogen`, the production model in the prompt's frontmatter. Another model may follow the new rules less well.
- No Lore MCP: the runs could not call `lore_search_tickets`, which the prompt asks for before a new task.
- The fixture's code is two files, so reading it for evidence took a few turns; on a large repository the "decide from the code" rule asks more of the agent.
- Wall time and cost are for a tiny repository and say nothing about a real run.
