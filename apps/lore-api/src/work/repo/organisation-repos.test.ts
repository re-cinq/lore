import { describe, it, expect } from "vitest";
import { withOnboarded } from "./organisation-repos.js";

describe("withOnboarded", () => {
  it("tells acme/old archived and onboarded, and acme/new neither archived nor onboarded", () => {
    expect(
      withOnboarded(
        [
          { full_name: "acme/old", owner: "acme", name: "old", archived: true },
          { full_name: "acme/new", owner: "acme", name: "new" },
        ],
        ["Acme/Old"],
      ),
    ).toEqual([
      {
        fullName: "acme/old",
        owner: "acme",
        name: "old",
        visibility: null,
        onboarded: true,
        archived: true,
      },
      {
        fullName: "acme/new",
        owner: "acme",
        name: "new",
        visibility: null,
        onboarded: false,
      },
    ]);
  });
});
