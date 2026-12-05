import { afterEach, describe, expect, it, vi } from "vitest";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { addPackHandlers } from "./handlers.js";
import { REPO_PACK_CHECK_EVENTS } from "./repo-pack-check-handlers.js";

const originalEnv = { ...process.env };

describe("addPackHandlers", () => {
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("registers the organisation pack's push and the three pull request events of the pack check", () => {
    const handlers = new Map<string, EventHandler>();

    addPackHandlers(handlers);

    expect([...handlers.keys()].sort()).toEqual(
      ["github.push", ...REPO_PACK_CHECK_EVENTS].sort(),
    );
  });

  it("logs that the pack check runs in lore-api, and fails nothing, for pull request 7 of acme/widgets when LORE_API_URL is unset", async () => {
    const logged: unknown[] = [];
    const handlers = new Map<string, EventHandler>();

    delete process.env.LORE_API_URL;
    vi.spyOn(console, "log").mockImplementation((line) => logged.push(line));
    addPackHandlers(handlers);
    await handlers.get("github.pull_request.opened")?.(
      { repo: "acme/widgets", pr_number: 7 },
      {} as never,
    );

    expect(logged).toEqual([
      "[stations] pack check of acme/widgets#7: no LORE_API_URL configured: the pack check runs in lore-api",
    ]);
  });
});
