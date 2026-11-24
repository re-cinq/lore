import { describe, it, expect } from "vitest";
import { legacyRoutePath } from "./legacy-route-redirects";

describe("legacy route redirects", () => {
  it("sends /assembly-lines/<id> to the same id under /assembly-runs", () => {
    expect(legacyRoutePath("/assembly-lines/abc-123/nodes")).toBe(
      "/assembly-runs/abc-123/nodes",
    );
  });

  it("sends the bare /assembly-lines to /assembly-runs", () => {
    expect(legacyRoutePath("/assembly-lines")).toBe("/assembly-runs");
  });

  it("sends /pipeline straight to /assembly-runs rather than through /assembly-lines", () => {
    expect([
      legacyRoutePath("/pipeline/abc-123"),
      legacyRoutePath("/pipeline"),
    ]).toEqual(["/assembly-runs/abc-123", "/assembly-runs"]);
  });

  it("sends /api/pipeline/<id> to the same id under /api/tasks", () => {
    expect(legacyRoutePath("/api/pipeline/abc-123/pr-status")).toBe(
      "/api/tasks/abc-123/pr-status",
    );
  });

  it.each([
    ["/Pipeline/AbC-123", "/assembly-runs/AbC-123"],
    ["/ASSEMBLY-LINES", "/assembly-runs"],
    ["/API/Pipeline/abc-123", "/api/tasks/abc-123"],
  ])("sends %s in any letter case to %s", (path, destination) => {
    expect(legacyRoutePath(path)).toBe(destination);
  });

  it.each(["/pipelines", "/assembly-runs/abc-123", "/repos/acme/pipeline"])(
    "leaves %s where it is",
    (path) => {
      expect(legacyRoutePath(path)).toBeNull();
    },
  );
});
