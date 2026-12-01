# What the code review misses, measured

**For people who change Lore's code-review prompts.** This records local tests, run on 2026-11-30, of generic additions to the `review-implementation` prompt for kinds of bug the review missed: work that repeats, callers who reach what is not theirs, reads of only the first page, and failures that leave something behind.

## Why we measured

lore-security#3135 added a weekly sweep that counts fix pull requests touching files of a change merged in the 14 days before. For each fix it listed the files of every earlier pull request again, and kept nothing between fixes: on a busy repository that is tens of thousands of GitHub calls in one run, on the installation's shared allowance. The hosted review approved the change twice. A person caught it, and three commits fixed it before merge.

The review missed it by design. Its implementation check reports only a `contradiction` (the code does something else than the story the tests tell) or a `missing_test`; the issue check compares the change with what the issue asked for. The sweep did what its tests said, and the issue said nothing about how many calls were acceptable, so no gap kind fit.

We wanted a check that is not about GitHub or this sweep, but about any loop that reads from outside more than it has to.

## Results

Each arm ran the whole story review (`review-story`, `review-implementation`, `review-issue`) three times on `claude-sonnet-5-5`, the hosted model, through `scripts/lore-review-readers.mjs`.

| Arm | Prompt | Commit reviewed | Cost gap on the repeated listing | Other cost gaps | Avg cost per review | Avg time of the implementation check |
|---|---|---|---|---|---|---|
| Baseline | as on main | `fddf808`, before the fix | **0/3** | 0 | $1.23 | 56 s |
| Cost v1 | + "grows with data it does not bound" | `fddf808` | **3/3** | 1 run proposed the cache as a second gap | $1.29 | 70 s |
| Control v1 | cost v1 | `430516f`, after the fix | — | **2/3 false alarms** (one read per merged PR, "no limit") | $1.17 | 71 s |
| Cost v2 | + "grows faster than the data it has to read" | `fddf808` | **3/3** | 1 run also noted a fix's own files read again | $1.08 | 84 s |
| Control v2 | cost v2 | `430516f` | — | **0/3** | $1.19 | 78 s |
| Other PR | cost v2 | lore-security#3603 at `42a217a` | — | 3/3, the same real finding (below) | $1.16 | 68 s |

What we read in it:

- **The current prompts never find it.** All three baseline runs asked for changes, for missing tests and for counts recorded before a failed read, and none mentioned the number of calls. That matches the hosted reviews.
- **v1 finds it but cannot stop.** Asked to report work "that grows with data it does not bound", the reviewer flagged the fixed code too: one listing per merged pull request still grows with the repository, and it invented 50 repositories of 300 pull requests to reach 15,000 calls.
- **v2 finds it and stops.** Saying that one read per record the job must read is the job's own size, and asking for the count next to that one-read-per-record count, kept every v2 finding on repeated work. Every v2 run on the bad commit placed the gap at `reworksPrior`'s `listFiles` call and proposed a per-run map of each pull request's files, which is Manuel's fix in `73db2ea`.
- **On an unrelated PR it found a real, small problem, three times out of three.** In #3603 `outsideFailureReader` remembers at most 1000 judged runs and clears all of them when full; with more than 1000 runs asked about per tick, every tick reads about 1000 of them from the floor again. That is true of the code as merged. It needs over 1000 parked auto-merge runs to matter, so a person would likely decline it, which the review already supports.
- **The cost is small.** The implementation check writes about 3,000 more output tokens and takes 15 to 30 seconds longer. The whole review stays near $1.20.

## Two more cases

To see that v2 is not tuned to the sweep it was written against, it was run on two other changes, each three times beside the current prompts.

| Case | Resource | Shape | Current prompts | v2 |
|---|---|---|---|---|
| **Real:** #284, the tick slice of "work several tickets at once" (`f44330a`), which #514 later fixed | GitHub and Postgres guard reads | `startUpTo` calls `pickBacklogTicket` once per free slot; each call walks the backlog from the top and asks the guards of every guarded ticket again | **0/3** | **3/3**, always at `implementation-loop-tick.ts:127` |
| **Seeded:** importance decay counts each agent again before evicting it, as asked in a written ticket; its new test passes | Postgres | the recount calls `countMemoriesByAgentOverCap`, the all-agents `GROUP BY` query, once per agent and keeps one row | **0/3** | **3/3**, always at `importance-decay.ts:33` |

- On #284, every v2 run described what #514's commit message says: guarded tickets ahead of the pick are checked again for every slot (one run: "5 × 201 = 1,005 ticket checks instead of 205"), and proposed starting the next walk after the picked ticket.
- On the seeded case, every v2 run saw that reusing the first list would bring back the stale count, so it proposed a count scoped to one agent rather than a cache.
- The current prompts read both changes closely (missing tests for a partial drop, for a failed start ending the remaining slots) and never mentioned the repeated reads.
- The #284 replay is a slice: only the tick, its tests, the guards, the ports and the `max_parallel` setting, on its parent commit, because the whole pull request is over the story review's 2 MB limit. Its issue check therefore reports the parts of the ticket left out of the slice as missing; that is the slice, not the prompt. Context files outside the backlog and loop code were dropped, since the term `run` from `loop-tick/run.ts` pulled in 340 unrelated ones.

## What we chose

`review-implementation` (#3654) now reports three more kinds: the v2 `cost` below, `access` and `failure`, each measured in its own section. The three are gap kinds in `libs/shared/src/work/review/story/story-answers.ts` and `story-model.ts`: without them the answer is rejected and the review comes back incomplete. Each is blocking, like `contradiction`. Floor migration 0030 puts the prompt on the floor.

The v2 wording:

> - `cost`: work the diff adds that grows faster than the data it has to read. Look at every loop over records read from outside (rows, files, pull requests, events, messages, users, pages of an API) and at what each turn does: a call to another service, a query, a process or a file read. One such operation per record the job must read is the job's own size and no gap. Report work that repeats: an operation inside a loop nested in another loop over outside records, so the count is their product, or the same item read again where an earlier read could be kept. Work out the count for a realistic large input, hundreds of records per loop, and write it and how you reached it in `detail`, next to the count one read per record would make. Place it on the line inside the inner loop that does the work and propose the change that brings it down to one read per record: keep a result instead of reading it again, or read in one call.

with the check's opening line changed to "report every gap between them, and every unbounded cost the code adds".

## A caller who reaches what is not theirs

The same day the bench took three cases of trust boundaries. `repo-secret-signs-other-events` is #3043, which shipped per-repository webhook secrets under which one repository's own secret was accepted for the App's revocation of any person, for another repository named in another letter case, and for renaming another repository; #3049 fixed all three. Its control is #3043 with that fix. `episode-agents-every-repo` is seeded: a list route beside `GET /api/episodes` that declares it spans repositories and leaves out the filter to the ones the person can read.

| Case | Today's prompt | With an `access` kind |
|---|---|---|
| #3043 | 1/3 (the letter case, as a contradiction) | 3/3 (revocation 3/3, letter case 3/3, rename 1/3) |
| #3043 with its fix (control) | no flag | no flag |
| Seeded cross-repository list | 1/3 (as a missing test) | 2/3 |

The `access` wording asks the check to name, for every way in the diff adds or changes, who can send it and what they reach. A case's `match` is tested against a finding's subject only: on the control, the reviewer raised other access gaps whose discussion mentioned a rename in passing, and those are not the fixed flaws.

Some of those other gaps may be real; they are followed up outside this document.

## Reading only the first page

Three cases: the open-run count of #284, which read the first page of the floor's run list (fixed by #495), #495's own page walk as the control, and a seeded GitHub read of labelled issues, one call of 100 with no paginate. Today's prompt found both bugs in 6 of 6 runs, as a contradiction ("Only the first page of open runs is read", "Open issues beyond the first 100 are dropped"), and raised none on the control: the issue asked for every record, so a read of one page contradicts it. No new kind was added. The cases stay as guards.

## A failing call that leaves something behind

Three cases. `run-feed-unhandled-rejection` is the run feed of #2295, which awaited the floor's read of a run's visits with nothing to catch a rejection; on 2026-11-13 a floor timeout crashed lore-api (#4606, the control). `ticket-start-mark-stuck` is seeded: a guard against a double click marks a ticket as starting before two reads that can throw, and clears the mark only when they answer.

| Case | Today's prompt | With a `failure` kind |
|---|---|---|
| #2295's run feed | 0/3 | 3/3 |
| #4606, the fix (control) | no flag | no flag |
| Seeded stuck mark | 3/3, as a contradiction | 3/3 |

On the run feed today's prompt asked for a test that a failed read rejects the join, which takes the rejection as wanted. With the `failure` kind every run put the gap on the failed read and proposed ending the viewer and its floor watch, which is #4606's fix; none said the process exits. The stuck mark was found either way, because its issue says the ticket can be started again.


## Found on the way

All three v1 control runs came back **incomplete** for a reason unrelated to the cost check: the issue check wrote an `untold` gap with `"proposal": ""`, and the gap schema requires a non-empty `proposal` when one is given (`text` is `min(1)`), so the issue check gave no answer. The issue prompt asks an `untold` gap to ask a question, so an empty proposal is a natural answer. The hosted review parses with the same schema, so this can mark a hosted review incomplete too. A gap with an empty proposal is now read as a gap with none (FR2.2e).

## The whole-diff reviewer

A pull request the story review cannot take, one over its 2 MiB evidence limit or one whose test imports lore-api's whole server, goes to the whole-diff reviewer (`code-review`, Gemini 4 Argon, over a checkout). It was run on the same cases, counting only blocking findings, since a suggestion does not stop a pull request. `open-runs-first-page` is skipped: its slice does not compile, which a reviewer that reads the checkout spends its findings on.

| Case | Today's prompt | With the three kinds |
|---|---|---|
| #3135 repeated listing | 0/3 (seen 2/3, as a suggestion) | 3/3 |
| #284 guards per slot | 0/3 (seen 3/3, as a suggestion) | 3/3 |
| Seeded recount query | 0/3 | 3/3 |
| #3043 webhook secrets | 2/3 | 3/3 |
| Seeded cross-repository list | 3/3 | 3/3 |
| #2295 run feed | 3/3 | 3/3 |
| Seeded stuck mark | 3/3 | 3/3 |
| Seeded first-page read | 3/3 | 3/3 |
| Four controls | clean | clean |

Reading the checkout, the whole-diff reviewer already found most access and failure flaws. Repeated work it missed, or filed as a suggestion. With the three kinds, each a blocking issue, it found all 9. The first count of this table said 6 of 9: three runs had named the right flaw, blocking and on the right line, in words the case's `match` did not cover ("inside the agents loop", "across 5 slots ... 500 guard queries"). Read by hand, they are catches, and the patterns now take those words too. The controls stay clean under them.

## Does a shorter prompt focus better?

`code-review` asks for much more than the three kinds: reading the change as its user, the conventions, a lint check. To see whether that length costs the defect check its focus, the three repeated-work cases and their control were run on 2026-12-01 with a prompt that keeps only the checkout instructions, the three kinds and the answer format, on the same model and checkouts.

| Case | Whole `code-review` | Defects only |
|---|---|---|
| #3135 repeated listing | 3/3 | 3/3 |
| #284 guards per slot | 3/3 | 3/3 |
| Seeded recount query | 3/3 | 3/3 |
| #3135 after its fix (control) | clean | clean |

The shorter prompt found nothing more, so on these cases the length of the prompt does not hide the defects, and the defect check stays a part of `code-review` rather than a station of its own. A case the whole prompt misses would be needed to tell the two apart.

## How it was run

- A worktree of lore-security `main` at `625b41e`, with the prompt variants in copies of `libs/shared/src/agent-defaults/` and the shared library rebuilt with `cost` added to the schema.
- Snapshots from `scripts/lore-review-snapshot.mjs --base e47c8df --head <commit>`. The discussion was issue #3109's text only: the pull request's description and comments describe the fix and would have given the answer away. For #3603 the discussion was its description; it has no linked issue.
- `claude -p` per step on the developer's machine, with the CLAUDE.md files and auto memory off, as the runner does. A wrapper kept each step's JSON output for cost and time.

## Limits

- Three runs per arm and three positive cases (two real, one seeded). v2 says one read per record is the job's own size, so a plain N+1, one query per row that a batch read would replace, is deliberately not reported.
- Only two changes were checked for false alarms: the fixed sweep and #3603. #3589 was too large for the story review (over 2 MB of evidence) and goes to the whole-diff reviewer, which this change does not touch.
- The hosted review runs on the floor; local runs use the same prompts and model but not the same agent image.
