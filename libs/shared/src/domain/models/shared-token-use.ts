import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/* `lore.shared_token_uses` — one row for every request lore-api accepted with the shared admin token read from its environment (FR-120). */

export const SHARED_TOKEN_USE_TABLE = "lore.shared_token_uses";

export const SharedTokenUseSchema = z.object({
  id: z.number(),
  usedAt: z.date(),
  caller: z.string().nullable(),
  githubRepoId: z.number().nullable(),
});

export type SharedTokenUse = z.infer<typeof SharedTokenUseSchema>;

export const SHARED_TOKEN_USE_COLUMNS = {
  id: "id",
  usedAt: "used_at",
  caller: "caller",
  githubRepoId: "github_repo_id",
} as const satisfies ColumnMap<SharedTokenUse>;
