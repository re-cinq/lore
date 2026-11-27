import { describe, expect, it } from "vitest";
import { authorHasWrite, type AuthorWriteDeps } from "./author-has-write.js";

const REPO = "acme/app";

function deps(permissions: Record<string, string>): AuthorWriteDeps {
  return {
    appLogin: async () => "lore-app[bot]",
    permissionOf: async (_repo, login) => permissions[login] ?? "none",
  };
}

describe("whether a pull request's author may write to the repository (FR-090)", () => {
  it("counts Lore's own App as an author with write, although GitHub reports a bot's permission as none", async () => {
    expect(await authorHasWrite(deps({}), REPO, "lore-app[bot]")).toBe(true);
  });

  it("counts an author with write, maintain or admin, and no author with less", async () => {
    const levels = deps({
      writer: "write",
      maintainer: "maintain",
      owner: "admin",
      reader: "read",
      triager: "triage",
    });

    expect(
      await Promise.all(
        ["writer", "maintainer", "owner", "reader", "triager", "stranger"].map(
          (login) => authorHasWrite(levels, REPO, login),
        ),
      ),
    ).toEqual([true, true, true, false, false, false]);
  });

  it("counts a pull request with no author as one without write", async () => {
    expect(await authorHasWrite(deps({}), REPO, undefined)).toBe(false);
  });

  it("counts another bot as an author without write", async () => {
    expect(await authorHasWrite(deps({}), REPO, "other-app[bot]")).toBe(false);
  });

  it("lets a failed permission lookup through", async () => {
    const failing: AuthorWriteDeps = {
      appLogin: async () => "lore-app[bot]",
      permissionOf: () => Promise.reject(new Error("GitHub answered 502")),
    };

    await expect(authorHasWrite(failing, REPO, "writer")).rejects.toThrow(
      "GitHub answered 502",
    );
  });
});
