import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nextDocPushOrder } from "../outbound/utopia/doc-push-order.js";

const ADD_SEQUENCE = readFileSync(
  join(
    import.meta.dirname,
    ...["..", "..", "..", "..", "deploy", "chart", "charts", "ui-helm"],
    "migrations",
    "0163_utopia_doc_push_order_seq.sql",
  ),
  "utf-8",
);
const SCHEMA = "it_push_order";
const MIGRATOR = "it_push_order_migrator";
const RUNTIME = "it_push_order_runtime";
const ISOLATED_SEQUENCE = `${SCHEMA}.utopia_doc_push_order`;

const isolated = (sql: string) =>
  sql
    .replaceAll("lore.utopia_doc_push_order", ISOLATED_SEQUENCE)
    .replaceAll(" TO lore;", ` TO ${RUNTIME};`);

const connect = (user: string) =>
  new pg.Pool({
    host: process.env.LORE_DB_HOST || "localhost",
    port: parseInt(process.env.LORE_DB_PORT || "5432", 10),
    database: process.env.LORE_DB_NAME || "lore",
    user,
    password: process.env.LORE_DB_PASSWORD || "test",
  });

const runtime = () => connect(process.env.LORE_DB_USER || "lore");

const superuser = () => connect(process.env.LORE_DB_SUPERUSER || "postgres");

const drawsAsRuntime = async (client: pg.PoolClient): Promise<string[]> => {
  await client.query(`CREATE ROLE ${MIGRATOR} NOLOGIN`);
  await client.query(`CREATE ROLE ${RUNTIME} NOLOGIN`);
  await client.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${MIGRATOR}`);
  await client.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${RUNTIME}`);
  await client.query(`SET LOCAL ROLE ${MIGRATOR}`);
  await client.query(isolated(ADD_SEQUENCE));
  await client.query(isolated(ADD_SEQUENCE));
  await client.query(`SET LOCAL ROLE ${RUNTIME}`);
  const draw = `SELECT nextval('${ISOLATED_SEQUENCE}')::text AS drawn`;
  const first = await client.query<{ drawn: string }>(draw);
  const second = await client.query<{ drawn: string }>(draw);

  return [first.rows[0].drawn, second.rows[0].drawn];
};

describe("migration 0163: the order of a document's pushes across lore-api processes", () => {
  let pools: [pg.Pool, pg.Pool, pg.Pool];

  beforeAll(() => {
    pools = [runtime(), runtime(), superuser()];
  });

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()));
  });

  it("hands two processes keys in the order they asked for them, and a second run changes nothing", async () => {
    const [first, second] = pools;

    await first.query(ADD_SEQUENCE);
    const earlier = await nextDocPushOrder(first);

    await second.query(ADD_SEQUENCE);
    const later = await nextDocPushOrder(second);

    expect([later, earlier].sort()).toEqual([earlier, later]);
  });

  it("lets a role that neither owns the sequence nor is a superuser draw from it, when another role ran the migration", async () => {
    const client = await pools[2].connect();

    try {
      await client.query("BEGIN");

      expect(await drawsAsRuntime(client)).toEqual(["1", "2"]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
