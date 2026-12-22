import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Report } from "@re-cinq/floor-client";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import {
  ANSWERED_STATIONS,
  missingAnsweredStations,
} from "@re-cinq/lore-shared/loops/answered-stations.js";
import {
  floorPlanLineState,
  floorSpecLineState,
  visitParkedOnSpecPr,
} from "@re-cinq/lore-shared/project/plans/floor-plan-runs.js";
import { planFloorOf } from "@re-cinq/lore-shared/project/plans/plan-floor.js";
import { floorRunFilters } from "../floor/floor-run-query.js";
import { agentShownOn } from "../plans/plan-agent-presence.js";
import { packExport, type NamedText } from "./pack-export.js";

const CHECKOUT = fileURLToPath(new URL("../../../../../", import.meta.url));
const PIPELINES_DIR = join(CHECKOUT, "libs/assembly-lines/src/floor-pipelines");
const AGENT_DEFAULTS_DIR = join(CHECKOUT, "libs/shared/src/agent-defaults");
const AGENT_SKILLS_DIR = join(CHECKOUT, "apps/mcp-server/agent-skills");
const EXPORT_TEMPLATE_DIR = fileURLToPath(
  new URL("./export-template/", import.meta.url),
);

const REPO = "re-cinq/lore";
const SPEC_PR_URL = "https://github.com/re-cinq/lore/pull/12";
const SUCCESS: Report = { outcome: "success" };

function namedFiles(dir: string, extension: string): NamedText[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      name: basename(name, extension),
      text: readFileSync(join(dir, name), "utf8"),
    }));
}

function filesUnder(root: string): { path: string; text: string }[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}

describe("Removing the feature-planning line (T010)", () => {
  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "exports no feature-planning folder from pack:export and ships no feature-planning pipeline file",
    () => {
      const exported = packExport({
        lines: namedFiles(PIPELINES_DIR, ".yaml"),
        agents: namedFiles(AGENT_DEFAULTS_DIR, ".md"),
        skills: namedFiles(join(AGENT_DEFAULTS_DIR, "skills"), ".md"),
        agentSkills: filesUnder(AGENT_SKILLS_DIR),
        templates: {
          readme: readFileSync(join(EXPORT_TEMPLATE_DIR, "README.md"), "utf8"),
          setup: readFileSync(
            join(EXPORT_TEMPLATE_DIR, "docs/setup.md"),
            "utf8",
          ),
          customStations: readFileSync(
            join(EXPORT_TEMPLATE_DIR, "docs/custom-stations-service.md"),
            "utf8",
          ),
        },
      });
      const exportedKeys = [...exported.keys()].sort();

      expect({
        featurePlanningPaths: exportedKeys.filter((path) =>
          path.startsWith("feature-planning/"),
        ),
        exportedPlanningLines: exportedKeys.filter((path) =>
          /^plan-[a-z]+\/assembly-line\.yaml$/.test(path),
        ),
      }).toEqual({
        featurePlanningPaths: [],
        exportedPlanningLines: [
          "plan-approve/assembly-line.yaml",
          "plan-create/assembly-line.yaml",
          "plan-prototype/assembly-line.yaml",
          "plan-refine/assembly-line.yaml",
          "plan-validate/assembly-line.yaml",
        ],
      });
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "drops feature-planning from ANSWERED_STATIONS while an already-open feature-planning run still reads by subject",
    async () => {
      const openAnalyze = planRun({
        id: "run-legacy-analyze",
        lineId: "feature-planning",
        subjectKey: "plan_id:p1",
      });
      const analyzeVisits = [
        planVisit("analyze", null, { runId: "run-legacy-analyze" }),
      ];
      const analyzeFloor = recordedPlanFloor({
        runs: [openAnalyze],
        visits: { "run-legacy-analyze": analyzeVisits },
      });
      const openMerged = planRun({
        id: "run-legacy-merged",
        lineId: "feature-planning",
        subjectKey: "plan_id:p2",
      });
      const mergedVisits = [
        planVisit(
          "open-spec-pr",
          { ...SUCCESS, produced: { pr_url: SPEC_PR_URL } },
          { runId: "run-legacy-merged" },
        ),
        planVisit("merged", null, { runId: "run-legacy-merged" }),
      ];
      const mergedFloor = recordedPlanFloor({
        runs: [openMerged],
        visits: { "run-legacy-merged": mergedVisits },
      });

      const lineState = await floorPlanLineState(
        planFloorOf(analyzeFloor.floor),
        {
          repo: REPO,
          planId: "p1",
        },
      );
      const specLineState = await floorSpecLineState(
        planFloorOf(mergedFloor.floor),
        { repo: REPO, planId: "p2" },
      );
      const parked = await visitParkedOnSpecPr(planFloorOf(mergedFloor.floor), {
        repo: REPO,
        prNumber: 12,
      });

      expect({
        answeredStationsEntry: Object.hasOwn(
          ANSWERED_STATIONS,
          "feature-planning",
        ),
        missingAnswered: missingAnsweredStations("feature-planning", []),
        lineState: {
          lineId: lineState?.lineId,
          status: lineState?.status,
          open: lineState?.open,
        },
        agentPresence: agentShownOn(openAnalyze, analyzeVisits),
        specLinePr: specLineState?.prNumber,
        parkedMergedVisit: parked?.visitId,
        subjectFilters: floorRunFilters({ repo: REPO, subjectKey: "plan:p1" }),
      }).toEqual({
        answeredStationsEntry: false,
        missingAnswered: [],
        lineState: {
          lineId: "run-legacy-analyze",
          status: "open",
          open: "analyze",
        },
        agentPresence: {
          planId: "p1",
          name: "Planning agent (writing the plan)",
        },
        specLinePr: 12,
        parkedMergedVisit: "visit-merged",
        subjectFilters: [
          {
            repo: "github.com/re-cinq/lore",
            subject: "plan_id:p1",
            open: true,
          },
          {
            repo: "github.com/re-cinq/lore",
            subject: "plan_id:p1",
            open: false,
          },
        ],
      });
    },
  );
});
