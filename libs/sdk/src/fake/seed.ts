// What a fake Lore starts with (specs/lore-sdk FR-025): the repositories it knows and what each holds, the organization's memories and its runs. Loop keys, plan types and task rows are read from the contract, so a seed cannot name what lore-api would not.

import { z } from "zod";
import { pathOf, validatorOf } from "../answer-check.js";
import type { JsonSchema } from "../contract-types.js";
import { SeedGit } from "./git-seed.js";
import { CONTRACT } from "../generated/contract.js";
import type { components } from "../generated/schema.js";

type Schemas = components["schemas"];

export type LoopKey = Schemas["LoopSwitch"]["key"];
export type PlanType = Schemas["PlanApproved"]["type"];
export type PlanStatus = Schemas["PlanApproved"]["status"];
export type RepoTask = Schemas["RepoTaskList"]["tasks"][number];
export type SpecDocument = Extract<
  Schemas["TraceRead"],
  { filePath: string; statements: unknown }
>;

function part(schema: JsonSchema, ...keys: string[]): JsonSchema {
  return keys.reduce((node, key) => node[key] as JsonSchema, schema);
}

function enumOf<Value extends string>(component: string, property: string) {
  return z.enum(
    part(CONTRACT.components[component], "properties", property)
      .enum as Value[],
  );
}

export const LOOP_KEYS = enumOf<LoopKey>("LoopSwitch", "key").options;

export type KnowledgeKind = NonNullable<
  Schemas["KnowledgeSearchResults"]["hits"][number]["kind"]
>;

const HELD_KINDS: Record<KnowledgeKind, true> = {
  docs: true,
  coverage: true,
  history: true,
  issues: true,
  memories: true,
  episodes: true,
};

export const KNOWLEDGE_KINDS = Object.keys(HELD_KINDS) as KnowledgeKind[];

const TRACE_ANSWERS =
  CONTRACT.answers["GET /api/repos/{owner}/{repo}/trace/{kind}"];
const TRACE_ANSWER = validatorOf(TRACE_ANSWERS["200"]);

const SeedComment = z
  .strictObject({
    id: z.int().positive().optional(),
    author: z.strictObject({ login: z.string(), id: z.int() }),
    body: z.string(),
    createdAt: z.string().default("1970-01-01T00:00:00.000Z"),
    updatedAt: z.string().optional(),
  })
  .transform((comment) => ({
    ...comment,
    updatedAt: comment.updatedAt ?? comment.createdAt,
  }));

/** A comment with no id takes its position in the issue, from 1. */
const SeedComments = z.array(SeedComment).transform((comments) =>
  comments.map((comment, position) => ({
    ...comment,
    id: comment.id ?? position + 1,
  })),
);

const SeedIssue = z.strictObject({
  number: z.int().positive(),
  title: z.string(),
  body: z.string().default(""),
  state: z.enum(["open", "closed"]).default("open"),
  labels: z.array(z.string()).default([]),
  /** The login of whoever opened the issue; an issue with none has no author. */
  author: z.string().optional(),
  pullRequest: z.boolean().optional(),
  comments: SeedComments.optional(),
});

const SeedLoop = z.strictObject({
  /** Off when not named. */
  enabled: z.boolean().optional(),
  /** Why the loop is paused; a loop with none is not paused. */
  paused: z.string().optional(),
});

const SeedPlan = z.strictObject({
  id: z.string().min(1),
  title: z.string(),
  type: enumOf<PlanType>("PlanApproved", "type").default("feature"),
  status: enumOf<PlanStatus>("PlanApproved", "status").default("in-review"),
  createdBy: z.string().default("seed"),
});

const SeedSpec = z
  .looseObject({ filePath: z.string() })
  .refine((spec) => TRACE_ANSWER.safeParse(spec).success, {
    message: "is not a trace document as lore-api answers one",
  }) as unknown as z.ZodType<SpecDocument>;

const SeedKnowledgeItem = z.strictObject({
  kind: z.enum(KNOWLEDGE_KINDS),
  /** The key Lore stores the item under, `doc:specs/a/spec.md` or `issue:12`. */
  key: z.string().min(1),
  content: z.string(),
});

const SeedRepo = z.strictObject({
  /** The team that owns the repository; none when not named. */
  team: z.string().optional(),
  /** The block the context builder answers for any question; none answers no text. */
  context: z.string().optional(),
  tasks: z
    .array(
      validatorOf(
        part(CONTRACT.components.RepoTaskList, "properties", "tasks", "items"),
      ) as z.ZodType<RepoTask>,
    )
    .default([]),
  loops: z.partialRecord(z.enum(LOOP_KEYS), SeedLoop).default({}),
  plans: z.array(SeedPlan).default([]),
  issues: z.array(SeedIssue).default([]),
  /** What each login may do on the repository; a login not named has no access. */
  collaborators: z
    .record(z.string(), z.enum(["admin", "write", "read", "none"]))
    .default({}),
  specs: z.array(SeedSpec).default([]),
  /** What the knowledge layer holds of the repository; a repository with none is not set up there. */
  knowledge: z.array(SeedKnowledgeItem).optional(),
  /** Whether the repository is archived, which the organisation list can leave out. */
  archived: z.boolean().optional(),
  /** What git holds of the repository; a repository with none answers the defaults. */
  git: SeedGit.optional(),
});

const SeedItem = z.strictObject({
  kind: z.enum(["value", "file", "git"]),
  ref: z.string(),
  by: z.string(),
  sha: z.string().optional(),
});

const SeedVisit = z.strictObject({
  id: z.string().min(1),
  iteration: z.int().default(1),
  openedAt: z.string().optional(),
  closedAt: z.string().nullable().default(null),
  needs: z.record(z.string(), z.string()).default({}),
  report: z
    .strictObject({
      outcome: z.string(),
      produced: z.record(z.string(), z.string()).default({}),
      error: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
});

const SeedNode = z.strictObject({
  name: z.string().min(1),
  outcome: z.string().nullable().default(null),
  logs: z.string().default(""),
  visits: z.array(SeedVisit).default([]),
});

const SeedRun = z.strictObject({
  id: z.string().min(1),
  line: z.string().min(1),
  repo: z.string(),
  status: z
    .enum(["queued", "running", "finished", "failed"])
    .default("finished"),
  outcome: z.string().nullable().default(null),
  nodes: z.array(SeedNode).default([]),
  startItems: z.record(z.string(), SeedItem).default({}),
  bag: z.record(z.string(), SeedItem).default({}),
});

const SeedMemory = z.strictObject({
  key: z.string().min(1),
  value: z.string(),
  agent_id: z.string().default("seed"),
});

export const SeedSchema = z.strictObject({
  repos: z.record(z.string().regex(/^[^/\s]+\/[^/\s]+$/), SeedRepo).default({}),
  memories: z.array(SeedMemory).default([]),
  /** The login Lore's own pull requests carry; `lore[bot]` when not named, none when null. */
  login: z.string().nullable().optional(),
  /** The organization's repositories beyond the seeded ones, which are not onboarded. */
  organisation: z
    .array(
      z.strictObject({
        fullName: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
        visibility: z.enum(["public", "private", "internal"]).optional(),
        archived: z.boolean().optional(),
      }),
    )
    .optional(),
  runs: z.array(SeedRun).default([]),
  blobs: z
    .record(
      z.string().regex(/^sha256-[0-9a-f]{64}$/),
      z
        .strictObject({
          mime: z.string().default("text/plain"),
          text: z.string().optional(),
          base64: z.string().optional(),
        })
        .refine(
          ({ text, base64 }) => (text === undefined) !== (base64 === undefined),
          { message: "give exactly one of text and base64" },
        ),
    )
    .default({}),
});

/** A seed as its author writes it: every part optional. */
export type Seed = z.input<typeof SeedSchema>;
/** A seed with every default filled in. */
export type FilledSeed = z.output<typeof SeedSchema>;

/** The seed with its defaults, or an Error naming the first path that does not fit. */
export function parseSeed(seed: unknown): FilledSeed {
  const parsed = SeedSchema.safeParse(seed);

  if (parsed.success) {
    return parsed.data;
  }
  const [issue] = parsed.error.issues;

  throw new Error(`invalid seed at ${pathOf(issue.path)}: ${issue.message}`);
}
