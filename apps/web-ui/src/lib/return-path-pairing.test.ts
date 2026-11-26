import { describe, it, expect } from "vitest";
import { returnPathOf } from "./return-path";

describe("returnPathOf for the pairing page", () => {
  it("keeps /auth/pair with its code so the person returns to confirm after signing in", () => {
    expect(returnPathOf("/auth/pair?code=ABCD2345")).toBe(
      "/auth/pair?code=ABCD2345",
    );
  });
});

describe("returnPathOf keeps no other /auth route behind the pairing exception", () => {
  it.each([
    "/auth/pair/../signin",
    "/auth/pair/../callback?code=x",
    "/auth/pairing",
    "/auth/pairx?code=ABCD2345",
    "//evil.example/auth/pair?code=ABCD2345",
    "/auth/pair\\..\\signin",
  ])("sends %s home instead", (requested) => {
    expect(returnPathOf(requested)).toBe("/");
  });
});
