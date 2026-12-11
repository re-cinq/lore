import { describe, expect, it } from "vitest";
import { pipelineOf, readPipelineFile } from "@re-cinq/floor-pipeline";
import { TRIAGE_PIPELINE_TEXT } from "./pack-fakes.fixtures.js";
import { lineFloorId } from "./repo-line-ids.js";
import { scopedPipeline } from "./scoped-pipeline.js";

const TRIAGE = pipelineOf(readPipelineFile(TRIAGE_PIPELINE_TEXT));
const WITH_SHARED_STATION = pipelineOf(
  readPipelineFile(
    TRIAGE_PIPELINE_TEXT.replace(
      "    - id: done\n",
      "    - id: done\n      station: post-comment@a1b2\n",
    ),
  ),
);

describe("lineFloorId", () => {
  it.each([
    ["acme/widgets", "triage-experiment", "acme-widgets-triage-experiment"],
    ["Acme/Widgets", "Triage", "acme-widgets-triage"],
    ["acme/My.Repo", "triage", "acme-my-d-repo-triage"],
    ["acme/my_repo", "triage", "acme-my-u-repo-triage"],
    ["acme/my-repo", "triage", "acme-my-repo-triage"],
  ])("names the line of %s called %s as %s", (repo, line, expected) => {
    expect(lineFloorId(repo, line)).toBe(expected);
  });

  it("keeps acme/my.repo, acme/my_repo and acme/my-repo apart, so one repository cannot overwrite another's line", () => {
    const ids = ["acme/my.repo", "acme/my_repo", "acme/my-repo"].map((repo) =>
      lineFloorId(repo, "triage"),
    );

    expect(new Set(ids).size).toBe(3);
  });
});

describe("scopedPipeline", () => {
  it("puts acme/widgets' line triage and its station work on the floor as acme-widgets-triage and acme-widgets-triage-work, and its new agent triager as acme-widgets-triager", () => {
    const scoped = scopedPipeline("acme/widgets", TRIAGE, new Set(["triager"]));

    expect({
      line: scoped.line?.id,
      nodes: scoped.line?.body.nodes,
      stations: scoped.stations.map((station) => [
        station.id,
        station.body.agentDefinition,
      ]),
    }).toEqual({
      line: "acme-widgets-triage",
      nodes: [
        {
          id: "work",
          station: "acme-widgets-triage-work",
          bind: { target: "repo" },
        },
        { id: "done" },
      ],
      stations: [["acme-widgets-triage-work", "acme-widgets-triager"]],
    });
  });

  it("keeps triager as written when a layer below supplies it, so the repository shares the agent", () => {
    const scoped = scopedPipeline("acme/widgets", TRIAGE, new Set());

    expect(
      scoped.stations.map((station) => station.body.agentDefinition),
    ).toEqual(["triager"]);
  });

  it("keeps post-comment@a1b2, a station the floor holds, as the file wrote it, and scopes work beside it", () => {
    const scoped = scopedPipeline(
      "acme/widgets",
      WITH_SHARED_STATION,
      new Set(),
    );

    expect(
      (scoped.line?.body.nodes as { station?: string }[]).map(
        (node) => node.station,
      ),
    ).toEqual(["acme-widgets-triage-work", "post-comment@a1b2"]);
  });

  it("gives the same station name of two lines of one repository two floor ids", () => {
    const other = { ...TRIAGE, line: { ...TRIAGE.line!, id: "second" } };
    const ids = [TRIAGE, other].flatMap((pipeline) =>
      scopedPipeline("acme/widgets", pipeline, new Set()).stations.map(
        (station) => station.id,
      ),
    );

    expect(ids).toEqual([
      "acme-widgets-triage-work",
      "acme-widgets-second-work",
    ]);
  });

  it("leaves the pipeline it was given as it was", () => {
    const before = structuredClone(TRIAGE);

    scopedPipeline("acme/widgets", TRIAGE, new Set(["triager"]));

    expect(TRIAGE).toEqual(before);
  });
});
