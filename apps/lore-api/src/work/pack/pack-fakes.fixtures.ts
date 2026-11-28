import type { Pipeline, Put } from "@re-cinq/floor-pipeline";
import type {
  FloorAgents,
  FloorAgentSettings,
} from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import {
  parseSkillFile,
  type SkillFile,
} from "@re-cinq/lore-shared/agent-defaults/skill-file.js";
import type { PackSyncState } from "@re-cinq/lore-shared";
import type { LeaseBackend } from "@re-cinq/lore-shared/project/leases/lease-backends.js";
import type { PackDeps } from "./apply-pack.js";
import type { ShippedCatalog } from "./pack-loader.js";
import type { PackFile } from "./fetch-pack.js";

export const SHIPPED_REVIEWER: FloorAgentSettings = {
  image: "agent:1",
  timeout_minutes: 30,
  prompt: "Review the diff.",
};

export const TRIAGE_AGENT_TEXT =
  "---\nimage: acme/agent:2\ntimeout_minutes: 10\n---\nTriage.\n";

export const TRIAGE_PIPELINE_TEXT = `line:
  id: triage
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
    agent_definition: triager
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

/** The pack's own version of the shipped line code-review, worked by the shipped agent reviewer. */
export const CODE_REVIEW_PIPELINE_TEXT = TRIAGE_PIPELINE_TEXT.replace(
  "id: triage",
  "id: code-review",
).replace("agent_definition: triager", "agent_definition: reviewer");

export function skillText(title: string, sentence: string): string {
  return [
    "---",
    `description: ${sentence}`,
    "---",
    `# ${title}`,
    sentence,
    "<!-- lore-help:begin -->",
    `**Summary.** ${sentence}`,
    "**Usage:** /skill",
    "<!-- lore-help:end -->",
    "",
  ].join("\n");
}

export const SHIPPED_TDD_START = parseSkillFile(
  "tdd-start",
  skillText("TDD start", "Starts a TDD cycle."),
);

export const ACME_REVIEW_TEXT = skillText(
  "Acme review",
  "Reviews the Acme way.",
);

export const EXTENSION: PackFile = {
  path: "code-review/agents/reviewer.extra.md",
  text: "Check our naming rules.",
};

export const EXTENDED_REVIEWER: FloorAgentSettings = {
  ...SHIPPED_REVIEWER,
  prompt: "Review the diff.\n\nCheck our naming rules.",
};

const SHIPPED_CATALOG: ShippedCatalog = {
  pipelines: ["code-review"],
  agents: new Map([["reviewer", SHIPPED_REVIEWER]]) as FloorAgents,
  skills: new Map([["tdd-start", SHIPPED_TDD_START]]),
};

export interface FakePack {
  commit: string;
  files: PackFile[];
  unreachable: Error | null;
  floorFailure: Error | null;
  floorAgents: Map<string, FloorAgentSettings>;
  floorPipelines: Set<string>;
  archived: string[];
  /** The shipped lines put back, by name. */
  shippedPuts: string[];
  agentPuts: string[];
  /** The org catalogue, by skill name. */
  catalogue: Map<string, SkillFile>;
  skillPuts: string[];
  skillRemovals: string[];
  sync: PackSyncState | null;
  release: string | null;
  deps(): PackDeps;
}

/** An in-memory floor, settings store and pack repository: the behavioural spec of the ports an apply is given. */
export function fakePack(): FakePack {
  const pack: FakePack = {
    commit: "c0ffee1",
    files: [],
    unreachable: null,
    floorFailure: null,
    floorAgents: new Map(),
    floorPipelines: new Set(),
    archived: [],
    shippedPuts: [],
    agentPuts: [],
    catalogue: new Map(),
    skillPuts: [],
    skillRemovals: [],
    sync: null,
    release: null,
    deps: () => depsOf(pack),
  };

  return pack;
}

function depsOf(pack: FakePack): PackDeps {
  return {
    config: { repo: "acme/pack", ref: "main" },
    env: {},
    now: () => new Date("2026-11-17T10:00:00.000Z"),
    fetch: async () => {
      if (pack.unreachable) {
        throw pack.unreachable;
      }

      return { commit: pack.commit, files: pack.files };
    },
    shipped: async () => SHIPPED_CATALOG,
    loreRelease: async () => pack.release,
    ...agentPortsOf(pack),
    ...pipelinePortsOf(pack),
    ...skillPortsOf(pack),
    ...syncPortsOf(pack),
  };
}

function syncPortsOf(pack: FakePack): Pick<PackDeps, "readSync" | "writeSync"> {
  return {
    readSync: async () => pack.sync,
    writeSync: async (state) => {
      pack.sync = state;
    },
  };
}

function agentPortsOf(
  pack: FakePack,
): Pick<PackDeps, "floorAgent" | "putAgent"> {
  return {
    floorAgent: async (name) => pack.floorAgents.get(name) ?? null,
    putAgent: async (name, settings) => {
      if (pack.floorFailure) {
        throw pack.floorFailure;
      }
      pack.agentPuts.push(name);
      pack.floorAgents.set(name, settings);
    },
  };
}

function skillPortsOf(
  pack: FakePack,
): Pick<PackDeps, "orgSkill" | "putSkill" | "removeSkill"> {
  return {
    orgSkill: async (name) => pack.catalogue.get(name) ?? null,
    putSkill: async (skill) => {
      pack.skillPuts.push(skill.name);
      pack.catalogue.set(skill.name, skill);
    },
    removeSkill: async (name) => {
      pack.skillRemovals.push(name);
      pack.catalogue.delete(name);
    },
  };
}

function pipelinePortsOf(
  pack: FakePack,
): Pick<PackDeps, "importPipeline" | "archivePipeline" | "putShippedPipeline"> {
  return {
    importPipeline: async (pipeline: Pipeline): Promise<Put[]> => {
      const id = pipeline.line?.id ?? "";
      const changed = !pack.floorPipelines.has(id);

      pack.floorPipelines.add(id);

      return [{ kind: "assembly-lines", id, changed }];
    },
    archivePipeline: async (name) => {
      pack.floorPipelines.delete(name);
      pack.archived.push(name);
    },
    putShippedPipeline: async (name) => {
      pack.shippedPuts.push(name);
    },
  };
}

export interface FakeLeases extends LeaseBackend {
  held: Map<string, string>;
}

/** An in-memory lease table: the behavioural spec of the LeaseBackend a sync takes its lease from. */
export function fakeLeases(): FakeLeases {
  const held = new Map<string, string>();

  return {
    held,
    acquire: async (branchName, _taskId, holder) => {
      const currentHolder = held.get(branchName);

      if (currentHolder !== undefined) {
        return { acquired: false, currentHolder };
      }
      held.set(branchName, holder);

      return { acquired: true };
    },
    refresh: async () => true,
    release: async (branchName, holder) =>
      held.get(branchName) === holder && held.delete(branchName),
    reapExpired: async () => [],
  };
}
