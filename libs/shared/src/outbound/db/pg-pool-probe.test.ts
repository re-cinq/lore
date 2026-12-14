import { describe, it, expect, afterEach } from "vitest";
import type pg from "pg";
import { testDatabase } from "../../lib/test-database.js";
import { initPool, getPool, isDbAvailable, endPools } from "./pg-pool.js";

const db = testDatabase();

const POOL_SIZE = 5;
const PROBE_TIMEOUT_MS = 1000;

afterEach(async () => {
  await endPools();
});

describe.skipIf(db.skipReason !== "")("the database probe", () => {
  it("answers true within 1 s while every one of the pool's 5 connections is held", async () => {
    initPool({
      LORE_DB_HOST: db.config.host,
      LORE_DB_PORT: String(db.config.port),
      LORE_DB_NAME: db.config.database,
      LORE_DB_USER: db.config.user,
      LORE_DB_PASSWORD: db.config.password,
    });
    const held: pg.PoolClient[] = await Promise.all(
      Array.from({ length: POOL_SIZE }, () => getPool().connect()),
    );

    const answer = await Promise.race([
      isDbAvailable(),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("timed out"), PROBE_TIMEOUT_MS),
      ),
    ]);

    held.forEach((client) => client.release());

    expect(answer).toEqual(true);
  });
});
