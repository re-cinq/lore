// What the floor sends to `POST /api/floor/git-credential` and what the route answers.
import { z } from "zod";

const SCHEDULE_NAME_MAX = 200;

/** How the run was started, as the floor knows it (`specs/visit-gateway-token` FR-050). */
const FloorRunStart = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("schedule"),
    name: z.string().min(1).max(SCHEDULE_NAME_MAX),
  }),
  z.object({ kind: z.literal("service") }),
]);

export const FloorGitCredentialBody = z.object({
  repoUrl: z.string().min(1),
  access: z.enum(["read", "write"]),
  /** The floor's run and visit asking; a request without either is refused with 400 (`specs/visit-gateway-token` FR-048). */
  runId: z.string().min(1),
  visitId: z.string().min(1),
  /** Read only for a run lore-api holds no start record of (FR-051); a floor that sends none is answered as before. */
  start: FloorRunStart.optional(),
});

export type FloorGitCredentialRequest = z.infer<typeof FloorGitCredentialBody>;

export type FloorGitCredentialResult =
  | { code: 200; body: { username: string; password: string } }
  | { code: 400 | 401 | 403 | 409 | 503; body: { error: string } };

export const refuse403 = (error: string): FloorGitCredentialResult => ({
  code: 403,
  body: { error },
});
