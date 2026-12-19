// The pending Refine in Postgres, one row per plan: `lore.plan_refine_asks`.

import {
  PLAN_REFINE_ASK_COLUMNS as COLUMNS,
  PLAN_REFINE_ASK_TABLE as TABLE,
} from "../../../domain/models/plan-refine-ask.js";
import type { PgPoolAccessor } from "../../../domain/memory-store-types.js";
import type { RefineAsk, RefineAsks, RefineSection } from "./refine-asks.js";

// The first section also goes into the old columns, so a pod of the previous version reads the ask through a rollout.
const UPSERT = `INSERT INTO ${TABLE}
  (${COLUMNS.planId}, ${COLUMNS.slot}, ${COLUMNS.title}, ${COLUMNS.baseHash}, ${COLUMNS.inputs}, ${COLUMNS.uses}, ${COLUMNS.brief}, ${COLUMNS.sections})
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  ON CONFLICT (${COLUMNS.planId}) DO UPDATE SET
    ${COLUMNS.slot} = EXCLUDED.${COLUMNS.slot},
    ${COLUMNS.title} = EXCLUDED.${COLUMNS.title},
    ${COLUMNS.baseHash} = EXCLUDED.${COLUMNS.baseHash},
    ${COLUMNS.inputs} = EXCLUDED.${COLUMNS.inputs},
    ${COLUMNS.uses} = EXCLUDED.${COLUMNS.uses},
    ${COLUMNS.brief} = EXCLUDED.${COLUMNS.brief},
    ${COLUMNS.sections} = EXCLUDED.${COLUMNS.sections},
    ${COLUMNS.askedAt} = now()`;

const SELECT_PENDING = `SELECT ${COLUMNS.sections}, ${COLUMNS.slot}, ${COLUMNS.title},
  ${COLUMNS.baseHash} AS "baseHash", ${COLUMNS.inputs}, ${COLUMNS.uses}, ${COLUMNS.brief}
  FROM ${TABLE} WHERE ${COLUMNS.planId}::text = $1`;

const DELETE_PENDING = `DELETE FROM ${TABLE} WHERE ${COLUMNS.planId}::text = $1`;

interface PendingRow {
  sections: RefineSection[] | null;
  slot: string | null;
  title: string | null;
  baseHash: string | null;
  inputs: unknown;
  uses: unknown;
  brief: string;
}

export function pgRefineAsks(db: PgPoolAccessor): RefineAsks {
  return {
    record: (ask) => record(db, ask),
    pending: async (planId) => {
      const { rows } = await db().query<PendingRow>(SELECT_PENDING, [planId]);
      const row = rows.at(0);

      return row
        ? { planId, sections: sectionsOf(row), brief: row.brief }
        : null;
    },
    clear: async (planId) => {
      await db().query(DELETE_PENDING, [planId]);
    },
  };
}

// A row a previous version wrote holds its one section in the old columns only.
function sectionsOf(row: PendingRow): RefineSection[] {
  if (row.sections) {
    return row.sections;
  }
  const { slot, title, baseHash, inputs, uses } = row;

  return slot === null || title === null || baseHash === null
    ? []
    : [{ slot, title, baseHash, inputs, uses }];
}

async function record(db: PgPoolAccessor, ask: RefineAsk): Promise<void> {
  await db().query(UPSERT, [
    ask.planId,
    ...oldColumnsOf(ask.sections.at(0)),
    ask.brief,
    JSON.stringify(ask.sections),
  ]);
}

const NO_COLUMNS = [null, null, null, null, null];

function oldColumnsOf(first: RefineSection | undefined) {
  return first
    ? [
        first.slot,
        first.title,
        first.baseHash,
        jsonOf(first.inputs),
        jsonOf(first.uses),
      ]
    : NO_COLUMNS;
}

// A jsonb column takes the text of the value, and `undefined` is SQL NULL rather than the string "undefined".
function jsonOf(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

export type { RefineAsk };
