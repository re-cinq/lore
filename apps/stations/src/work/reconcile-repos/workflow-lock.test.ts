import { onboardLockKey } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { withWorkflowLock, workflowLockKey } from "./workflow-lock.js";

function pool(options: {
  locked: boolean;
  unlockFails?: boolean;
  onboardingHolds?: boolean;
}) {
  const did: string[] = [];
  const client = {
    query: async (sql: string, params: unknown[]) => {
      const unlock = sql.includes("pg_advisory_unlock");

      const onboarding = sql.includes("(hashtext($1))");

      did.push(`${unlock ? "unlock" : "try"} ${String(params[0])}`);

      enforceTrue(!(unlock && options.unlockFails), Error, "connection lost");

      return {
        rows: [
          { locked: onboarding ? !options.onboardingHolds : options.locked },
        ],
      };
    },
    release: (error?: Error) => {
      did.push(error ? "discard connection" : "release connection");
    },
  };

  return { pool: { connect: async () => client } as unknown as Pool, did };
}

describe("withWorkflowLock", () => {
  it("runs the step between taking and releasing the repository's lock, on one connection", async () => {
    const { pool: db, did } = pool({ locked: true });

    const answer = await withWorkflowLock(db, "Acme/Repo", async () => {
      did.push("step");

      return 7;
    });

    expect({ answer, did }).toEqual({
      answer: { held: true, value: 7 },
      did: [
        `try ${workflowLockKey("acme/repo")}`,
        "step",
        `unlock ${workflowLockKey("acme/repo")}`,
        "release connection",
      ],
    });
  });

  it("leaves the repository to the holder, running nothing, when the lock is taken", async () => {
    const { pool: db, did } = pool({ locked: false });

    const answer = await withWorkflowLock(db, "o/a", async () => {
      did.push("step");
    });

    expect({ answer, did }).toEqual({
      answer: { held: false },
      did: [`try ${workflowLockKey("o/a")}`, "release connection"],
    });
  });

  it("releases the lock when the step fails, and passes the step's error on", async () => {
    const { pool: db, did } = pool({ locked: true });

    await expect(
      withWorkflowLock(db, "o/a", () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect(did.slice(1)).toEqual([
      `unlock ${workflowLockKey("o/a")}`,
      "release connection",
    ]);
  });

  it("takes the key onboarding serializes on (the hashtext of its lock key, as onboarding hashes it) on the same connection when the step asks, once, and releases it with the repository's lock", async () => {
    const { pool: db, did } = pool({ locked: true });

    const answer = await withWorkflowLock(db, "o/a", async (session) => [
      await session.holdOnboarding(),
      await session.holdOnboarding(),
    ]);

    expect({ answer, did }).toEqual({
      answer: { held: true, value: [true, true] },
      did: [
        `try ${workflowLockKey("o/a")}`,
        `try ${onboardLockKey("o/a")}`,
        `unlock ${onboardLockKey("o/a")}`,
        `unlock ${workflowLockKey("o/a")}`,
        "release connection",
      ],
    });
  });

  it("holds onboarding for O/A, stored with capitals, on the lower-case key lore-api takes for every spelling of the name, before the step reads or writes a row", async () => {
    const { pool: db, did } = pool({ locked: true });

    await withWorkflowLock(db, "O/A", async (session) => {
      await session.holdOnboarding();
      did.push("step reads and writes the row");
    });

    expect(did.slice(0, 3)).toEqual([
      `try ${workflowLockKey("O/A")}`,
      "try lore.onboard:o/a",
      "step reads and writes the row",
    ]);
  });

  it("answers that the onboarding key is not held, and unlocks only its own lock, while an onboarding submission holds that key", async () => {
    const { pool: db, did } = pool({ locked: true, onboardingHolds: true });

    const answer = await withWorkflowLock(db, "o/a", (session) =>
      session.holdOnboarding(),
    );

    expect({ answer, did }).toEqual({
      answer: { held: true, value: false },
      did: [
        `try ${workflowLockKey("o/a")}`,
        `try ${onboardLockKey("o/a")}`,
        `unlock ${workflowLockKey("o/a")}`,
        "release connection",
      ],
    });
  });

  it("discards the connection, which ends its session and so the lock, when the unlock fails", async () => {
    const { pool: db, did } = pool({ locked: true, unlockFails: true });

    const answer = await withWorkflowLock(db, "o/a", async () => "done");

    expect({ answer, last: did.at(-1) }).toEqual({
      answer: { held: true, value: "done" },
      last: "discard connection",
    });
  });
});
