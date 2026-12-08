import { describe, expect, it } from "vitest";
import {
  failureClass,
  owedAgain,
  PART_OWED_FOR_MS,
  retryWaitSeconds,
} from "./part-retry.js";

describe("the waits of a part the coverage mirror owes again", () => {
  it("waits 30, 60, 120, 240, 480 and then 600 s before the 1st to 7th send again", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(retryWaitSeconds)).toEqual([
      30, 60, 120, 240, 480, 600, 600,
    ]);
  });
});

describe("why a send of a part failed", () => {
  it("names a 400 whose body says timeout refused, a 503 busy and fetch failed no_answer", () => {
    expect(
      [
        "1 of 1 items failed: x: utopia answered 400: timeout field invalid",
        "1 of 1 items failed: x: utopia answered 503: busy",
        "fetch failed",
      ].map((message) => failureClass(new Error(message))),
    ).toEqual(["refused", "busy", "no_answer"]);
  });

  it("owes a part that got no answer a minute short of a day after CI sent it again, and not one a day old", () => {
    const noAnswer = new Error("fetch failed");

    expect([
      owedAgain(noAnswer, 0, PART_OWED_FOR_MS - 60_000),
      owedAgain(noAnswer, 0, PART_OWED_FOR_MS),
    ]).toEqual([true, false]);
  });

  it("names Postgres terminating the connection (57P01) and a lost connection (08006) database, and a missing table (42P01) other", () => {
    const pgError = (code: string) =>
      Object.assign(new Error("terminating connection"), { code });

    expect(
      ["57P01", "08006", "42P01"].map((code) => failureClass(pgError(code))),
    ).toEqual(["database", "database", "other"]);
  });

  it("owes a part whose owed sweep could not be recorded because Postgres was shutting down", () => {
    const shutdown = Object.assign(
      new Error("terminating connection due to administrator command"),
      { code: "57P01" },
    );

    expect(owedAgain(shutdown, 0, 60_000)).toBe(true);
  });

  it("gives up a part Utopia called a duplicate, and owes again one answered 429 and one Postgres rolled back for a deadlock (40P01)", async () => {
    const duplicate = new Error(
      "1 of 1 items failed: x: duplicate, another document holds this content",
    );
    const busy = new Error(
      "1 of 1 items failed: x: utopia answered 429: slow down",
    );
    const deadlock = Object.assign(new Error("deadlock detected"), {
      code: "40P01",
    });

    expect(
      [duplicate, busy, deadlock].map((failure) =>
        owedAgain(failure, 0, 60_000),
      ),
    ).toEqual([false, true, true]);
  });
});
