import { describe, it, expect } from "vitest";
import { Project } from "../lib/project.js";
import { InMemoryRepoEvents } from "./repo-events-memory.js";

function projectOf(repo: string, events: InMemoryRepoEvents) {
  return new Project(repo, new Map([["repoEvents", events]]), {});
}

describe("the events of a/b", () => {
  it("lists github.push and never c/d's github.issue captured after it", async () => {
    const events = new InMemoryRepoEvents();

    events.record({
      repo: "a/b",
      eventName: "github.push",
      capturedAt: new Date("2026-12-01T10:00:00Z"),
    });
    events.record({
      repo: "c/d",
      eventName: "github.issue",
      capturedAt: new Date("2026-12-01T11:00:00Z"),
    });

    const page = await projectOf("a/b", events).events.page({
      limit: 10,
      offset: 0,
    });

    expect(page).toEqual([
      {
        id: "1",
        eventName: "github.push",
        source: "internal",
        params: {},
        capturedAt: new Date("2026-12-01T10:00:00Z"),
        status: "undelivered",
      },
    ]);
  });

  it("answers the delivered report of event 1", async () => {
    const events = new InMemoryRepoEvents();
    const id = events.record({
      repo: "a/b",
      eventName: "ci.tests",
      capturedAt: new Date("2026-12-01T10:00:00Z"),
      payload: { tests: [{ id: "t1" }] },
      status: "done",
    });

    expect(await projectOf("a/b", events).events.payload(id)).toEqual({
      tests: [{ id: "t1" }],
    });
  });

  it("answers null for c/d's event 1 asked for as a/b's", async () => {
    const events = new InMemoryRepoEvents();
    const id = events.record({
      repo: "c/d",
      eventName: "ci.tests",
      capturedAt: new Date("2026-12-01T10:00:00Z"),
      payload: { tests: [] },
    });

    expect(await projectOf("a/b", events).events.payload(id)).toBeNull();
  });
});
