import { describe, it, expect } from "vitest";
import { installBackend } from "../../domain/knowledge-backend.js";
import { utopiaReadsFrom } from "./utopia-reads.js";

describe("utopiaReadsFrom and the install's default store", () => {
  it("gives a reader exactly where the install's default store is utopia", () => {
    const installs = [
      { UTOPIA_API_URL: "http://utopia", UTOPIA_TOKEN: "utp_pat_1" },
      { UTOPIA_API_URL: "http://utopia" },
      { UTOPIA_TOKEN: "utp_pat_1" },
      {},
    ];

    expect(installs.map((env) => utopiaReadsFrom(env) !== null)).toEqual(
      installs.map((env) => installBackend(env) === "utopia"),
    );
  });
});
