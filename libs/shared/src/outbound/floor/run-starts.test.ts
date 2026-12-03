import { describe, expect, it } from "vitest";
import { gitItem, valueItem } from "./floor-items.js";
import { recordedFloor } from "./recorded-floor.js";
import {
  unrecordedRunOf,
  withRunStarts,
  type RunStartRow,
  type RunStartStore,
} from "./run-starts.js";

const REPO_GITHUB_ID = 4242;

function freshRunFixture() {
  return buildRunFixture({ joined: false });
}

function joinedRunFixture() {
  return buildRunFixture({ joined: true });
}

function buildRunFixture(outcome: { joined: boolean }) {
  const recorded = recordedFloor(() => ({
    run: { id: "run-1" },
    joined: outcome.joined,
  }));
  const rows: RunStartRow[] = [];
  const store: RunStartStore = {
    githubRepoIdOf: async () => REPO_GITHUB_ID,
    record: async (row) => {
      rows.push(row);
    },
  };

  return { ...recorded, rows, client: withRunStarts(recorded.floor, store) };
}

const startedBy = (value?: string) => ({
  repo: "github.com/acme/app",
  startItems: {
    repo: gitItem("acme/app", "main"),
    ...(value === undefined ? {} : { started_by: valueItem(value) }),
  },
});

describe("withRunStarts", () => {
  it("stores a person start with the actor and the repository's GitHub id", async () => {
    const { client, rows } = freshRunFixture();

    await client.lines.start("code-review", startedBy("person:123"));

    expect(rows).toEqual([
      {
        runId: "run-1",
        startKind: "person",
        actorGithubId: 123,
        githubRepoId: REPO_GITHUB_ID,
      },
    ]);
  });

  it("stores a schedule start with a null actor", async () => {
    const { client, rows } = freshRunFixture();

    await client.lines.start("code-review", startedBy("schedule"));

    expect(rows[0]).toMatchObject({
      startKind: "schedule",
      actorGithubId: null,
    });
  });

  it("stores an event with no author as an event with a null actor", async () => {
    const { client, rows } = freshRunFixture();

    await client.lines.start("code-review", startedBy("event:"));

    expect(rows[0]).toMatchObject({ startKind: "event", actorGithubId: null });
  });

  it("writes nothing when the start joined an open run", async () => {
    const { client, rows } = joinedRunFixture();

    await client.lines.start("code-review", startedBy("person:123"));

    expect(rows).toEqual([]);
  });

  it("refuses a start without started_by or with another shape before the floor is called", async () => {
    const { client, requests } = freshRunFixture();

    const outcomes = await Promise.allSettled([
      client.lines.start("code-review", startedBy()),
      client.lines.start("code-review", startedBy("unknown:1")),
    ]);

    expect({
      statuses: outcomes.map((outcome) => outcome.status),
      requests: requests.length,
    }).toEqual({ statuses: ["rejected", "rejected"], requests: 0 });
  });
});

function recordingFixture({
  joined,
  record,
}: {
  joined: boolean;
  record: () => Promise<void>;
}) {
  const recorded = recordedFloor(() => ({ run: { id: "run-1" }, joined }));
  const client = withRunStarts(recorded.floor, {
    githubRepoIdOf: async () => REPO_GITHUB_ID,
    record,
  });
  const started = client.lines
    .start("code-review", startedBy("person:123"))
    .then(
      (run) => run,
      (error: unknown) => error,
    );
  const cancels = () =>
    recorded.requests.filter((request) => request.path.endsWith("/cancel"))
      .length;

  return { started, cancels };
}

describe("withRunStarts when the start of a run it created cannot be recorded", () => {
  const recordDown = new Error("run_starts is down");

  it("throws the record's own error, names the run it created for that error, and cancels nothing", async () => {
    const { started, cancels } = recordingFixture({
      joined: false,
      record: () => Promise.reject(recordDown),
    });
    const outcome = await started;

    expect(outcome).toBe(recordDown);
    expect({
      message: (outcome as Error).message,
      unrecorded: unrecordedRunOf(outcome),
      cancels: cancels(),
    }).toEqual({
      message: "run_starts is down",
      unrecorded: { runId: "run-1", lineId: "code-review" },
      cancels: 0,
    });
  });

  it("names no run for a start that joined an open run, which records nothing", async () => {
    const joinedDown = new Error("never thrown");
    const { started, cancels } = recordingFixture({
      joined: true,
      record: () => Promise.reject(joinedDown),
    });

    expect({
      outcome: await started,
      unrecorded: unrecordedRunOf(joinedDown),
      cancels: cancels(),
    }).toEqual({
      outcome: { run: { id: "run-1" }, joined: true },
      unrecorded: undefined,
      cancels: 0,
    });
  });

  it("names no run for a start that was recorded, nor for a value that is no error", async () => {
    const { started, cancels } = recordingFixture({
      joined: false,
      record: async () => undefined,
    });
    const outcome = await started;

    expect({
      unrecorded: [outcome, "a string", undefined].map(unrecordedRunOf),
      cancels: cancels(),
    }).toEqual({ unrecorded: [undefined, undefined, undefined], cancels: 0 });
  });
});
