import { describe, expect, it } from "vitest";
import type { IssueEvent } from "../../outbound/project/lib/github-port.js";
import {
  queueLabelsOf,
  readTicketOwner,
  ticketOwnerOf,
} from "./ticket-owner.js";

const QUEUE_LABELS = queueLabelsOf({});

const labeled = (label: string, actorId: number): IssueEvent => ({
  event: "labeled",
  label,
  createdAt: "2026-12-01T00:00:00Z",
  actorId,
  actorIsBot: false,
});

const botLabeled = (label: string, actorId: number): IssueEvent => ({
  ...labeled(label, actorId),
  actorIsBot: true,
});

describe("ticketOwnerOf", () => {
  it("answers 22, the newest person to add lore, over 11 who added it before", () => {
    expect(
      ticketOwnerOf({
        events: [labeled("lore", 11), labeled("lore", 22)],
        authorId: 5,
        queueLabels: QUEUE_LABELS,
      }),
    ).toBe(22);
  });

  it("answers 11 who added lore, passing over the bot 99 that added priority:medium after", () => {
    expect(
      ticketOwnerOf({
        events: [labeled("lore", 11), botLabeled("priority:medium", 99)],
        authorId: 5,
        queueLabels: QUEUE_LABELS,
      }),
    ).toBe(11);
  });

  it("answers 33 who added priority:high by hand", () => {
    expect(
      ticketOwnerOf({
        events: [labeled("priority:high", 33)],
        queueLabels: QUEUE_LABELS,
      }),
    ).toBe(33);
  });

  it("answers 44 who added lore:implementation", () => {
    expect(
      ticketOwnerOf({
        events: [labeled("lore:implementation", 44)],
        queueLabels: QUEUE_LABELS,
      }),
    ).toBe(44);
  });

  it("answers the author 5 when the only label a person added is bug", () => {
    expect(
      ticketOwnerOf({
        events: [labeled("bug", 11), botLabeled("priority:medium", 99)],
        authorId: 5,
        queueLabels: QUEUE_LABELS,
      }),
    ).toBe(5);
  });

  it("answers the author 5 when the lore label's event names no one", () => {
    expect(
      ticketOwnerOf({
        events: [
          {
            event: "labeled",
            label: "lore",
            createdAt: "2026-12-01T00:00:00Z",
          },
        ],
        authorId: 5,
        queueLabels: QUEUE_LABELS,
      }),
    ).toBe(5);
  });

  it("answers null with no labeler and no author", () => {
    expect(ticketOwnerOf({ events: [], queueLabels: QUEUE_LABELS })).toBeNull();
  });
});

describe("queueLabelsOf", () => {
  it("answers the repository's dispatch label build-me with lore:implementation and the three priorities", () => {
    expect([...queueLabelsOf({ dispatch_label: "build-me" })]).toEqual([
      "build-me",
      "lore:implementation",
      "priority:high",
      "priority:medium",
      "priority:low",
    ]);
  });

  it("answers lore as the dispatch label when the settings name none", () => {
    expect(queueLabelsOf(null).has("lore")).toBe(true);
  });
});

describe("readTicketOwner", () => {
  it("answers 66 who added the repository's dispatch label build-me", async () => {
    expect(
      await readTicketOwner(
        {
          events: async () => [labeled("build-me", 66)],
          rawSettings: async () => ({ dispatch_label: "build-me" }),
        },
        5,
      ),
    ).toBe(66);
  });

  it("rejects with GitHub's error when the issue's events cannot be read", async () => {
    await expect(
      readTicketOwner(
        {
          events: async () => {
            throw new Error("GitHub answered 502");
          },
          rawSettings: async () => ({}),
        },
        5,
      ),
    ).rejects.toThrow(new Error("GitHub answered 502"));
  });
});
