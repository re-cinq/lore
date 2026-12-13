import { describe, it, expect, vi } from "vitest";
import { InMemorySettings } from "@re-cinq/lore-shared/project/settings/settings-memory.js";

const held = new InMemorySettings([
  {
    full_name: "o/r",
    settings: {
      trust: { level: "docs", successful_tasks: 0 },
      utopia: { kb_id: "kb-1", edge_relations: { covers: "draining" } },
    },
  },
]);
const readBeforeTheChange = held.rawSettings.bind(held);

held.rawSettings = async (repo: string) => {
  const read = await readBeforeTheChange(repo);

  await held.setSetting(repo, "utopia", {
    kb_id: "kb-1",
    edge_relations: { covers: "writing" },
  });

  return read;
};

vi.mock("../../outbound/queues.js", () => ({
  settings: () => held,
  pipeline: () => ({}),
  memoryLifecycle: () => ({}),
}));

import { promoteTrust } from "./merge-outcome.js";

describe("banking a merge for a repo's trust", () => {
  it("banks one merge for o/r and keeps covers at writing, which a switch-over set after the bank read the settings", async () => {
    await promoteTrust("o/r");

    expect(await readBeforeTheChange("o/r")).toEqual({
      trust: { level: "docs", successful_tasks: 1 },
      utopia: { kb_id: "kb-1", edge_relations: { covers: "writing" } },
    });
  });
});
