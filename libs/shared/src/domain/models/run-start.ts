import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/** `lore.run_starts` — why and by whom a floor run was started: a person, an event with its author, or a schedule. `actorGithubId` is null for a schedule and for an event with no resolvable author. */

export const RunStartSchema = z.object({
  runId: z.string(),
  startKind: z.enum(["person", "event", "schedule"]),
  actorGithubId: z.number().int().nullable(),
  githubRepoId: z.number().int(),
  createdAt: z.date(),
});

export type RunStart = z.infer<typeof RunStartSchema>;

export const RUN_START_COLUMNS = {
  runId: "run_id",
  startKind: "start_kind",
  actorGithubId: "actor_github_id",
  githubRepoId: "github_repo_id",
  createdAt: "created_at",
} as const satisfies ColumnMap<RunStart>;

export const RUN_START_TABLE = "lore.run_starts";
