import { describe, expect, it } from "vitest";
import { githubNamesAnotherId } from "./github-repo-identity.js";

const answers = (id: string) => async () => ({ id, ownerId: "2001" });
const noAnswer = async (): Promise<never> => {
  throw new Error("Not Found");
};

describe("githubNamesAnotherId", () => {
  it("passes the recorded id 1001, and refuses id 4004 or a lookup GitHub does not answer", async () => {
    expect({
      sameId: await githubNamesAnotherId("acme/app", "1001", answers("1001")),
      anotherId: await githubNamesAnotherId(
        "acme/app",
        "1001",
        answers("4004"),
      ),
      unanswered: await githubNamesAnotherId("acme/app", "1001", noAnswer),
    }).toEqual({ sameId: false, anotherId: true, unanswered: true });
  });
});
