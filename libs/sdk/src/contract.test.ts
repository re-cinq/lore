import { describe, expect, it } from "vitest";
import { CONTRACT } from "./generated/contract.js";
import { SDK_ROUTES } from "./routes.js";

describe("the generated contract", () => {
  it("holds the answers of the 44 routes SDK_ROUTES names and of no other", () => {
    expect({
      routes: SDK_ROUTES.length,
      answered: Object.keys(CONTRACT.answers).sort(),
    }).toEqual({
      routes: 44,
      answered: SDK_ROUTES.map(
        ({ method, path }) => `${method.toUpperCase()} ${path}`,
      ).sort(),
    });
  });
});
