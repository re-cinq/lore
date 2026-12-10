---
title: Build a station on your machine
description: From an empty folder to a station that answers a visit in floor studio, against a fake Lore, in about ten minutes. Then the same station against a real Lore, and how to ship it.
sidebar:
  order: 2
  label: Build a station on your machine
---

This guide takes you from an empty folder to a station of your own that answers a visit, on your machine, with no cluster. Three things run side by side:

- **floor studio** stands in for the floor. It reads your lines, runs one as a test, and hands your station its visits.
- **The fake Lore** stands in for lore-api. It answers what your station asks Lore, from a file.
- **Your station** is one TypeScript file. It is the same file you later ship.

The station of this guide reads a GitHub issue through Lore and files a second issue that sums it up.

## 1. What you need

- Node 22.18 or newer, which runs a TypeScript file as it is.
- Nothing else for this guide. A line that also has agent stations needs `claude` or `codex` on your machine, because floor studio runs an agent with your own command-line tool.

## 2. A folder with a line

```bash
mkdir my-stations && cd my-stations
npm init -y
npm pkg set type=module
npm install @re-cinq/lore-sdk @re-cinq/floor-station
mkdir -p pack/issue-summary
```

Every command of this guide runs in `my-stations`, and so does each terminal it opens.

A pack is a folder with one folder per line. To start from the lines Lore ships instead, clone the template as the pack in place of the last command, then add the folder of your line to it:

```bash
git clone https://github.com/re-cinq/lore-assembly-lines pack
mkdir pack/issue-summary
```

Save the line as `pack/issue-summary/assembly-line.yaml`. It has one station of `kind: service`, which is the kind your own code serves:

```yaml
# yaml-language-server: $schema=https://re-cinq.github.io/floor/schemas/pipeline.schema.json
line:
  id: issue-summary
  entry: summarise
  exit: done
  fail: stopped
  args:
    repo:
      kind: value
    issue_number:
      kind: value
      subject: true
  nodes:
    - id: summarise
      station: summarise-issue
    - id: done
    - id: stopped
  edges:
    - from: summarise
      to: done
      on: success
    - from: summarise
      to: stopped
      on: failed
stations:
  summarise-issue:
    description: Reads the issue from Lore and files a second issue that sums it up.
    kind: service
    outcomes:
      - success
      - failed
    outcome_descriptions:
      success: The summary issue is filed.
      failed: The issue could not be read, so no summary is filed.
    needs:
      - name: repo
        kind: value
      - name: issue_number
        kind: value
    produces:
      - name: summary_issue
        kind: value
```

## 3. The station

Save this as `my-station.ts`:

```ts
import { defineStation } from "@re-cinq/floor-station";
import { LoreClient, LoreError } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

function nullWhenNotFound(error: unknown): null {
  if (error instanceof LoreError && error.code === "not_found") {
    return null;
  }
  throw error;
}

defineStation("summarise-issue", async ({ needs }) => {
  const { issues } = lore.project(needs.repo);
  const number = Number(needs.issue_number);
  const issue = await issues.get(number).catch(nullWhenNotFound);

  if (issue === null) {
    return {
      outcome: "failed",
      error: `no issue #${needs.issue_number} in ${needs.repo}`,
    };
  }
  const summary = await issues.create({
    title: `Summary of #${issue.number}: ${issue.title}`,
    body: (issue.body ?? "").split(". ")[0],
    labels: ["summary"],
  });

  return {
    outcome: "success",
    produced: { summary_issue: String(summary.number) },
  };
});
```

- `defineStation` claims the visits of the station named `summarise-issue`. The name must equal the station's key in the line file.
- `needs` holds what the line handed the visit: here the repository and the issue number.
- `LoreClient.fromEnv()` reads `LORE_API_URL` and `LORE_TOKEN`. The station does not know which Lore it talks to.
- A call Lore refuses rejects with a `LoreError`. `nullWhenNotFound` turns only `not_found` into the outcome `failed`; any other refusal, such as a token Lore does not know, is thrown, and `defineStation` reports the visit failed with the error's words.
- The result is one of the outcomes the station declares, and what it produces.

[The SDK pages](/lore/sdk/install/) list every call of the client. `@re-cinq/lore-sdk/station` holds helpers for reading what an agent wrote, such as `resultTextFromOutput` and `parsePullRequestUrl`.

## 4. Start floor studio

In a first terminal, in `my-stations`:

```bash
npx @re-cinq/floor-studio ./pack
```

It opens the studio's page in your browser, starts a floor on your machine, and prints the file that says how a station connects to it:

```text
floor-studio: floor for your own stations: /…/my-stations/pack/.floor-studio/floor.env
```

The file holds `FLOOR_API_URL` and `FLOOR_SERVICE_TOKEN`. They stay the same each time you start the studio on this pack.

## 5. Start the fake Lore

Save this as `seed.json`. It is what the fake Lore holds: one repository with two issues.

```json
{
  "repos": {
    "acme/payments": {
      "issues": [
        { "number": 411, "title": "Rotate the signing keys" },
        {
          "number": 412,
          "title": "Retry webhooks",
          "body": "Stripe retries a webhook for 3 days. Dedupe on the event id."
        }
      ]
    }
  }
}
```

In a second terminal, in `my-stations`, where `seed.json` is:

```bash
npx @re-cinq/lore-sdk fake --seed seed.json
```

```text
lore-sdk: fake Lore at http://127.0.0.1:41873
  export LORE_API_URL=http://127.0.0.1:41873
  export LORE_TOKEN=lore_fake_…
```

## 6. Run the station

In a third terminal, in `my-stations`, paste the two `export` lines the fake Lore printed, then start the station with the studio's `floor.env`:

```bash
node --env-file=pack/.floor-studio/floor.env my-station.ts
```

It prints nothing and keeps running: it is waiting for a visit.

## 7. Run the line

On the studio's page:

1. Open the line `issue-summary`.
2. Pick a workspace folder, where the studio records the run.
3. Fill in the inputs: `repo` is `acme/payments` and `issue_number` is `412`.
4. Press **Start**.

The visit of `summarise` is claimed by your station, which reports `success`, and the line ends at `done`. The visit shows what the station produced: `summary_issue` is `413`, the number of the issue it filed. Ask the fake Lore for it, in the third terminal:

```bash
curl -s -H "Authorization: Bearer $LORE_TOKEN" "$LORE_API_URL/api/repos/acme/payments/issues/413"
```

Start the line again with `issue_number` `999`. The fake Lore has no such issue, so the station reports `failed` and the line ends at `stopped`.

After you change `my-station.ts`, stop it with Ctrl-C, start it again, and start the line again.

## 8. Point it at another Lore

The station reads two variables, so pointing it elsewhere changes no code.

| Lore | `LORE_API_URL` | `LORE_TOKEN` |
| --- | --- | --- |
| the fake Lore | what `lore-sdk fake` printed | what it printed |
| a Lore stack on your machine | `http://localhost:3001` | a token of that stack |
| your real Lore | its address | a token with the `read` scope only |

Use a token with only the `read` scope against a real Lore. A test run with a token that can write files real issues in real repositories, every time you press Start. With a read token, this guide's station reads the real issue and is then refused when it files the summary, which is what you want from a test.

To try a refusal without a real Lore, start the fake with `--scope read`.

## 9. Ship it

The file you tested is the file you ship. In the cluster it needs the same four variables, with the real floor's address and service token and your Lore's address and a scoped token.

- [Create a station service](/lore/station-services/create/) covers the image's variables, the Secret and the network policy.
- [Start a line from your service](/lore/station-services/start-a-line/) covers starting your line for a GitHub issue. In the studio you start a line by hand; in the cluster a start goes through lore-api.
- [A complete example](/lore/station-services/example/) is a whole service with its Deployment.

## When it does not work

| What you see | Why | What to do |
| --- | --- | --- |
| The visit waits and the station does nothing | The station was started without `--env-file=pack/.floor-studio/floor.env`, or with the `floor.env` of another pack, or its name is not the station's key in the line file. | Start the station with the `floor.env` of the pack the studio has open. Compare the name in `defineStation` with the key under `stations:`. |
| The station stops at once with `LoreClient.fromEnv: LORE_API_URL is not set` | The two `LORE_*` lines were not pasted in this terminal. | Paste the `export` lines the fake Lore printed. |
| The visit fails for an issue the fake Lore holds | The station's token was refused: the report's error says `answered 401: invalid token` when the fake Lore was started again, since each start makes a new token. The studio's page shows the outcome alone for now ([floor#284](https://github.com/re-cinq/floor/issues/284)); a cluster's run page shows the error. | Paste the fake Lore's new `export` lines and start the station again. |
| The report's error says `answered 403: insufficient scope` | The token lacks the scope the call needs. | Against the fake, start it without `--scope`, so its token can read and write. Against a real Lore with a read token, this is the refusal you asked for. |
| `the studio runs claude and codex agents` | An agent station of the line is on a Gemini model, which floor studio cannot run yet. | Set that agent to a Claude model for the local run. |
| The studio refuses to start the line | A node of the line fans out, or pins a station to a version. The studio runs neither. | Test such a line on a cluster. |
