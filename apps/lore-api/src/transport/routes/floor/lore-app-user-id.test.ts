import { describe, expect, it } from "vitest";
import { loreAppUserIdReader } from "./lore-app-user-id.js";

function lookup(answers: Array<number | Error>) {
  const asked: string[] = [];

  return {
    asked,
    userIdOfLogin: async (repo: string, login: string) => {
      asked.push(`${repo}:${login}`);
      const answer = answers.shift();

      if (answer === undefined || answer instanceof Error) {
        throw answer ?? new Error("no answer");
      }

      return answer;
    },
  };
}

describe("loreAppUserIdReader", () => {
  it("resolves the login of Lore's own App to id 9001 with one GitHub read, and answers later callers from memory", async () => {
    const github = lookup([9001]);
    const read = loreAppUserIdReader(async () => "lore-agent[bot]");

    const ids = [
      await read("re-cinq/lore", github),
      await read("re-cinq/otto", github),
    ];

    expect({ ids, asked: github.asked }).toEqual({
      ids: [9001, 9001],
      asked: ["re-cinq/lore:lore-agent[bot]"],
    });
  });

  it("answers undefined and asks GitHub nothing where Lore runs on a plain token and has no App login", async () => {
    const github = lookup([9001]);
    const read = loreAppUserIdReader(async () => undefined);

    expect({
      id: await read("re-cinq/lore", github),
      asked: github.asked,
    }).toEqual({ id: undefined, asked: [] });
  });

  it("throws a failed GitHub read rather than answering an id, and asks again on the next call", async () => {
    const github = lookup([new Error("GitHub 502"), 9001]);
    const read = loreAppUserIdReader(async () => "lore-agent[bot]");

    const first = await read("re-cinq/lore", github).catch(
      (error: Error) => error.message,
    );

    expect([first, await read("re-cinq/lore", github)]).toEqual([
      "GitHub 502",
      9001,
    ]);
  });
});
