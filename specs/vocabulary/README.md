# The shared vocabulary of Lore's spec models

Each spec is converted into a Maude model by itself. Two models can only contradict each other when they speak of the same thing with the same fact. This folder holds those facts: the things several specs speak of, named once.

The vocabulary decides nothing. It holds sorts, facts, lookups and phrases. It holds no `holds`, no sayings, no rules and no scenarios. What a switch left unset means, when a pause holds, which label makes a ticket: specs say that.

## How a spec uses it

A check file loads the kernel, then the vocabulary, then the specs:

```maude
load ../../kernel/all.maude
load ../vocabulary/all.maude
load spec.maude
```

A model includes the modules it speaks of, or `LORE-VOCABULARY` for all of them:

```maude
mod AUTO-MERGE is
  including LORE-LOOPS .
  including LORE-PULLS .
```

Three things hold for every module:

- **A sort is open.** Where a spec needs a state the vocabulary lacks, it adds a constructor: `op superseded : -> Outcome [ctor] .` It never declares a second sort for the same thing.
- **A thing has an identity.** A fact names its repository, its loop, its pull request or its run, so a world can hold two of them and two specs can mean the same one.
- **`called(X)` is the one spelling.** Sayings and phrases name a repository, a loop, a line, a label or a tool by `called`, so two specs write the same subject: `"pause of " + called(LOOP)`.

## The concepts

### Repositories (`repositories.maude`, `LORE-REPOSITORIES`)

A repository Lore holds a row for, and how far its onboarding got. `appRepo` and `libRepo` are two repositories any model may use.

```maude
eq start("tick") = repo(appRepo, onboardingMerged) repo(libRepo, onboardingPullOpen) .
crl [tick-starts-run] : { repo(REPO, onboardingMerged) SOUP } => { ... } if ... .
```

`known(REPO, SOUP)` says Lore holds a row. `isOnboarded(REPO, SOUP)` says its onboarding pull request is merged.

### People, callers and scopes (`people.maude`, `LORE-PEOPLE`)

A person (`anna`, `ben`), whether they are an org member, their web session, and the level GitHub gives them on a repository. A caller is who makes a request: a person, a service, an agent on its visit token, or nobody. A scope is what a Lore token carries.

```maude
eq start("write") = member(anna) session(anna, sessionLive) access(anna, appRepo, writeLevel) .
ceq holds("x:A1", switched(PERSON, REPO) SOUP) = false if not may(PERSON, REPO, maintainLevel, SOUP) .
```

`may(PERSON, REPO, LEVEL, SOUP)` compares levels in GitHub's order. `signedIn(PERSON, SOUP)` reads the session.

### The floor: lines, runs, stations and visits (`floor.maude`, `LORE-FLOOR`)

The glossary's execution model. A `Line` is an AssemblyLine, the blueprint. A `Run` is an AssemblyRun, one execution of a line on a repository. A `Station` is one node of a line. A `Visit` is a StationRun: `stationRun(RUN, STATION, ROUND)`, the glossary's (run, node, iteration).

```maude
ops awaitCi fixCi : -> Station [ctor] .
eq start("ci") = run(runOne, appRepo, implementationLine, runWalking)
  visit(stationRun(runOne, awaitCi, 1), visitWaiting) .
```

A run is `runQueued`, `runWalking` or `settled(OUTCOME)`. The vocabulary declares no station: every line has its own, so the spec declares the ones it speaks of and gives each its `called`. `working`, `settledAs`, `openRun` and `standsAt` are the lookups.

### Loops (`loops.maude`, `LORE-LOOPS`)

The seven loops a repository can switch: `implementation`, `review`, `merge`, `triage`, `upkeep`, `digest`, `tickets`. A loop has a switch and may have a pause beside it.

```maude
eq start("paused") = loopSwitch(appRepo, tickets, switchedOn) loopPause(appRepo, tickets, causedBy(runOne), noEnd) .
eq isOn(REPO, LOOP, SOUP) = switchOf(REPO, LOOP, SOUP) =/= switchedOff .
```

`switchOf` answers `notSet` when the settings say nothing. Whether `notSet` is on or off differs per loop, and a spec says which. `pauseStored` says a pause is stored, not that it still holds.

### Issues and labels (`tickets.maude`, `LORE-TICKETS`)

An issue of a repository, `issueNo(REPO, NUMBER)`, open or closed, with the labels it carries. A ticket is an issue the backlog holds. `onIssue(RUN, ISSUE)` says which issue a run works on.

```maude
eq start("backlog") = issue(issueNo(appRepo, 7), issueOpen) labelled(issueNo(appRepo, 7), priorityLabel) .
op reproducedLabel : -> Label [ctor] .
```

### Pull requests (`pulls.maude`, `LORE-PULLS`)

A pull request, `pullNo(REPO, NUMBER)`, with three facts of its own: its state, what its checks say, how its review stands. `author`, `closes` and `onPull` link it to a person, an issue and a run.

```maude
eq start("review") = pull(pullNo(appRepo, 1), pullOpen) checks(pullNo(appRepo, 1), checksPassed)
  reviewOf(pullNo(appRepo, 1), noReview) author(pullNo(appRepo, 1), ben) .
```

A spec that does not care about the review leaves that fact out. `stillOpen` and `checksOf` are the lookups.

### Tasks (`tasks.maude`, `LORE-TASKS`)

The record Lore keeps of one piece of work on a repository (`pipeline.tasks`). `onTask(RUN, TASK)` says which task a run works on.

```maude
eq start("onboard") = task(taskOne, appRepo, taskRunning) onTask(runOne, taskOne) .
```

### Plans, documents and statements (`plans.maude`, `LORE-PLANS`)

A plan people and the planning agent write. A document on the default branch, `docAt(REPO, PATH)`, with its kind and the status of its header. A statement of a document, `statementAt(DOC, LINE)`, with what its linked tests say.

```maude
eq start("drift") = document(docAt(appRepo, "specs/x/spec.md"), specDoc, statusDraft)
  statement(statementAt(docAt(appRepo, "specs/x/spec.md"), 12), validated) .
```

### Memory and context (`memory.maude`, `LORE-MEMORY`)

A memory under an agent id and a key, an episode, an extracted fact with its confidence tier and validity, the entities and edges of the knowledge graph, and the store a repository's context is read from. The sort is `AgentId`, not `Agent`: the glossary keeps Agent for one run of the CLI, and calls the identity memories are kept under a session.

```maude
ops oldFact newFact : -> FactId [ctor] .
eq start("conflict") = factRow(oldFact, tierObserved, validNow) factRow(newFact, tierObserved, validNow) .
```

`Key`, `FactId` and `Entity` have no constructors here. A spec declares the ones it speaks of.

### Requests and tools (`requests.maude`, `LORE-REQUESTS`)

One shared way to note that a request was made and how it was answered, and the MCP tools by their names.

```maude
crl [reader-posts] : { SOUP } => { requested(asPerson(ben), "POST /api/task") answeredWith(asPerson(ben), "POST /api/task", "403") SOUP } if ... .
eq holds("x:R2", answeredWith(asPerson(PERSON), "POST /api/task", "403") SOUP) = not may(PERSON, appRepo, writeLevel, SOUP) .
```

The request and the status are the strings the sayings use (`answers("x:R1", "POST /api/task", "status", "403")`). That is why this bookkeeping is shared: an older spec's rule that says "a writer is never refused here" can only be broken by a newer spec's rule if both note the refusal the same way.

## What stays private

Rule of thumb for a converter: **a fact is shared when another spec could say something different about the same thing.** Everything else is private.

Private, declared in the spec's own module:

- **Bookkeeping of the spec's own statements.** `startedPaused`, `seen`, `retried`, `counted`: a fact added so an invariant can fail. It carries the identity of the shared thing it is about (`armed(PULL)`, not `armed`), and its comment says it is bookkeeping.
- **Steps of the spec's own procedure.** The stages of a job, the phases of a sweep, the states of a page or a form.
- **Things only this spec speaks of.** A cache entry, a ring buffer, a release, a favicon. If a second spec comes to speak of it, the second includes the first, as the skill says.
- **Finer states of a shared thing.** They are private constructors of the shared sort, not a private sort: `op outOfCredit : -> VisitState [ctor] .`
- **The spec's own stations, labels, tools, keys and entities**, as constructors of `Station`, `Label`, `Tool`, `Key`, `Entity`.

Never private:

- A second sort or fact for a repository, a person, a loop, a line, a run, a visit, an issue, a pull request, a task, a plan, a document, a statement, a memory or a fact of the store.
- A second spelling of a subject. Use `called`, and write a route exactly as the spec that first named it does.
- A world of one. `loopOff` with no repository and `checks(greenChecks)` with no pull request cannot meet another spec's facts. Name the thing.

Names to keep clear of: Maude knows one sort per name and merges operators of one name and one domain across every module loaded together. A private sort must not reuse a vocabulary sort's name (`Run`, `Scope`, `Station`, `Label`, `Key`) for something else, and a private constant must not reuse a vocabulary constant's name. The linter reports the second as `shared-operator-name`.

## Moving the existing models

`mapping.json` lists the private declarations of the 54 converted specs that are a shared operator under another name or shape, with how the arguments map. It lists only the ones that are certain.
