import { afterEach, describe, expect, it, vi } from "vitest";

const onboardedRepos = vi.fn(async () => [{ full_name: "o/a" }]);

vi.mock("../../outbound/queues.js", () => ({
  settings: () => ({ onboardedRepos }),
}));

const { NO_LORE_API, runReconcileRepos } = await import("./run.js");

describe("runReconcileRepos", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    onboardedRepos.mockClear();
  });

  it("refuses with its fixed line and reads no repository when no LORE_API_URL is configured", async () => {
    vi.stubEnv("LORE_API_URL", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const summary = await runReconcileRepos();

    expect({
      summary,
      reposRead: onboardedRepos.mock.calls.length,
      fetched: fetchSpy.mock.calls.length,
    }).toEqual({ summary: NO_LORE_API, reposRead: 0, fetched: 0 });
  });
});
