import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/** `pipeline.api_tokens` — a scoped bearer token for the Lore API; stores a SHA-256 `tokenHash` only, and revocation is `revokedAt` (not a delete) so an audited token's history survives it. A `user` token is one person's web session: it carries their login, name, avatar and the org repos they can read. */

export const ApiTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  tokenHash: z.string(),
  scopes: z.array(z.string()),
  createdBy: z.string(),
  expiresAt: z.date().nullable(),
  revokedAt: z.date().nullable(),
  lastUsed: z.date().nullable(),
  createdAt: z.date(),
  kind: z.enum(["service", "user", "ci"]),
  login: z.string().nullable(),
  displayName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  repos: z.array(z.string()),
  githubId: z.number().nullable().optional(),
  githubRepoId: z.string().nullable(),
  generation: z.number().int().nullable().optional(),
  releaseKind: z.string().nullable().optional(),
  /** True for a CI token minted at a person's direct request. False, the column's default, for one a repository's secret may hold: a person's mint does not revoke it, and its use revokes the repository's older CI tokens (#4342). */
  handedToPerson: z.boolean().optional(),
});

export type ApiToken = z.infer<typeof ApiTokenSchema>;

export const API_TOKEN_COLUMNS = {
  id: "id",
  name: "name",
  tokenHash: "token_hash",
  scopes: "scopes",
  createdBy: "created_by",
  expiresAt: "expires_at",
  revokedAt: "revoked_at",
  lastUsed: "last_used",
  createdAt: "created_at",
  kind: "kind",
  login: "login",
  displayName: "display_name",
  avatarUrl: "avatar_url",
  repos: "repos",
  githubId: "github_id",
  githubRepoId: "github_repo_id",
  generation: "generation",
  releaseKind: "release_kind",
  handedToPerson: "handed_to_person",
} as const satisfies ColumnMap<ApiToken>;

export const API_TOKEN_TABLE = "pipeline.api_tokens";
