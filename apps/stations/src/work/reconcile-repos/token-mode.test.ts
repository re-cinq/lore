import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it } from "vitest";
import {
  dropSharedSecret,
  moveToken,
  type TokenMoveDeps,
} from "./token-mode.js";

describe("moveToken", () => {
  it("writes the stored CI token to LORE_INGEST_TOKEN and records token_moved only after the write, then writes nothing again", async () => {
    const { deps, writes, row } = workingScene({ token_moved: false });

    await moveToken(deps);
    await moveToken(deps);

    expect({ writes, moved: row.token_moved }).toEqual({
      writes: [{ name: "LORE_INGEST_TOKEN", value: "lore_ci_key" }],
      moved: true,
    });
  });

  it("leaves token_moved false when the secret write fails", async () => {
    const { deps, row } = failingWriteScene({ token_moved: false });

    await expect(moveToken(deps)).rejects.toThrow("secret write refused");
    expect(row.token_moved).toBe(false);
  });
});

describe("dropSharedSecret", () => {
  it("deletes LORE_INGEST_TOKEN and records the deletion only after it", async () => {
    const { deps, steps } = dropScene();

    await dropSharedSecret(deps);

    expect(steps).toEqual(["delete LORE_INGEST_TOKEN", "record"]);
  });

  it("leaves the deletion unrecorded when GitHub refuses it", async () => {
    const { deps, steps } = dropScene(new Error("secret delete refused"));

    await expect(dropSharedSecret(deps)).rejects.toThrow(
      "secret delete refused",
    );
    expect(steps).toEqual(["delete LORE_INGEST_TOKEN"]);
  });
});

function dropScene(refusal?: Error) {
  const steps: string[] = [];

  return {
    deps: {
      deleteSecret: async (name: string) => {
        steps.push(`delete ${name}`);
        enforceTrue(!refusal, Error, refusal?.message ?? "");
      },
      recordDeleted: async () => {
        steps.push("record");
      },
    },
    steps,
  };
}

function workingScene(row: { token_moved: boolean }) {
  const writes: { name: string; value: string }[] = [];

  return {
    deps: tokenDeps(row, async (name, value) => {
      writes.push({ name, value });
    }),
    writes,
    row,
  };
}

function failingWriteScene(row: { token_moved: boolean }) {
  return {
    deps: tokenDeps(row, () =>
      Promise.reject(new Error("secret write refused")),
    ),
    row,
  };
}

function tokenDeps(
  row: { token_moved: boolean },
  writeSecret: (name: string, value: string) => Promise<void>,
): TokenMoveDeps {
  return {
    tokenMoved: async () => row.token_moved,
    mint: async () => "lore_ci_key",
    writeSecret,
    recordMoved: async () => {
      row.token_moved = true;
    },
  };
}
