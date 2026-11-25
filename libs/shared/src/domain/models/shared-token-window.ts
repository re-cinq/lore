import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/* `lore.shared_token_window` — the one row holding when the shared admin token's 30-day watch started and when lore-api last reported itself running (FR-407, FR-126). */

export const SHARED_TOKEN_WINDOW_TABLE = "lore.shared_token_window";

export const SharedTokenWindowSchema = z.object({
  startedAt: z.date(),
  heartbeatAt: z.date(),
});

export type SharedTokenWindow = z.infer<typeof SharedTokenWindowSchema>;

export const SHARED_TOKEN_WINDOW_COLUMNS = {
  startedAt: "started_at",
  heartbeatAt: "heartbeat_at",
} as const satisfies ColumnMap<SharedTokenWindow>;
