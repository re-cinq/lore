import type { Pool } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { PgAudit } from "@re-cinq/lore-shared/project/audit/audit-pg.js";
import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import { DB_UNAVAILABLE } from "../common-schemas.js";

/** The audit log on the pool at hand when a write is made, since the pool may not exist when routes are assembled. */
export function auditOn(getPool: () => Pool | null): AuditPort {
  const now = (): PgAudit => {
    const pool = getPool();

    enforceTrue(pool, apiError(503), DB_UNAVAILABLE);

    return new PgAudit(pool);
  };

  return {
    write: (entry) => now().write(entry),
    hasEntry: (...args) => now().hasEntry(...args),
  };
}
