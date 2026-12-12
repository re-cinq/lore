import { describe, expect, it } from "vitest";
import {
  EXTENDED_REVIEWER,
  EXTENSION,
  fakeLeases,
  fakePack,
  SHIPPED_REVIEWER,
} from "../work/pack/pack-fakes.fixtures.js";
import { syncPack } from "../work/pack/sync-pack.js";

const ACME_PIPELINE = `line:
  id: acme-flow
  entry: work
  exit: done
  args:
    repo:
      kind: git
      subject: true
  nodes:
    - id: work
      station: work
      bind:
        target: repo
    - id: done
  edges:
    - from: work
      to: done
      on: success
    - from: work
      to: work
      on: failed
      iteration_max: 1
stations:
  work:
    description: Works the ticket.
    kind: agent
    agent_definition: acme-worker
    conversation: new
    outcomes:
      - success
      - failed
    result_required: true
    needs:
      - name: target
        kind: git
        path: target
    produces: []
`;

const ACME_WORKER =
  "---\nimage: acme/agent:2\ntimeout_minutes: 10\n---\nWork the ticket.\n";

async function appliedScratchPack() {
  const pack = fakePack();

  pack.files = [
    EXTENSION,
    { path: "acme-flow/assembly-line.yaml", text: ACME_PIPELINE },
    { path: "acme-flow/agents/acme-worker.md", text: ACME_WORKER },
  ];
  pack.floorAgents.set("reviewer", SHIPPED_REVIEWER);
  const result = await syncPack(pack.deps(), fakeLeases(), "replica-a");

  return { pack, result };
}

describe("a scratch pack applied to an install", () => {
  it("appends the extension to the shipped prompt of the reviewer", async () => {
    const { pack } = await appliedScratchPack();

    expect(pack.floorAgents.get("reviewer")).toEqual(EXTENDED_REVIEWER);
  });

  it("imports the new acme-flow pipeline and its new agent", async () => {
    const { pack } = await appliedScratchPack();

    expect({
      pipelines: [...pack.floorPipelines],
      worker: pack.floorAgents.get("acme-worker")?.image,
    }).toEqual({ pipelines: ["acme-flow"], worker: "acme/agent:2" });
  });

  it("records the head commit and what the pack supplies in pack.sync", async () => {
    const { pack } = await appliedScratchPack();

    expect(pack.sync).toMatchObject({
      repo: "acme/pack",
      commit: "c0ffee1",
      agent_count: 2,
      line_count: 1,
      extra_count: 1,
      refused_files: [],
      agents: expect.arrayContaining(["reviewer", "acme-worker"]),
      pipelines: ["acme-flow"],
      error: null,
    });
  });
});
