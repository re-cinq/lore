import { describe, it, expect, vi, afterEach } from "vitest";
import pg from "pg";
import {
  NO_TEST_DATABASE_REASON,
  probeTestDatabase,
  refuseConnectionsWithoutTestDatabase,
  requireTestDatabase,
  testDatabase,
} from "./test-database.js";

describe("testDatabase", () => {
  it("skips with the opt-in reason when the environment names no test database", () => {
    const db = testDatabase({ PGHOST: "localhost", PGPORT: "5432" });

    expect(db.skipReason).toBe(NO_TEST_DATABASE_REASON);
    expect(db.config.host).toBe("no-test-database.invalid");
  });

  it("skips for PGDATABASE=lore without LORE_TEST_DATABASE=1", () => {
    expect(testDatabase({ PGDATABASE: "lore" }).skipReason).toBe(
      NO_TEST_DATABASE_REASON,
    );
  });

  it("skips for LORE_TEST_DATABASE=true, which is not the opt-in value 1", () => {
    expect(testDatabase({ LORE_TEST_DATABASE: "true" }).skipReason).toBe(
      NO_TEST_DATABASE_REASON,
    );
  });

  it("returns the PG* config when LORE_TEST_DATABASE=1", () => {
    const db = testDatabase({
      LORE_TEST_DATABASE: "1",
      PGHOST: "db.ci",
      PGPORT: "55432",
      PGDATABASE: "lore",
      PGUSER: "ci",
      PGPASSWORD: "test",
    });

    expect(db).toEqual({
      config: {
        host: "db.ci",
        port: 55432,
        database: "lore",
        user: "ci",
        password: "test",
      },
      skipReason: "",
    });
  });

  it("returns localhost:5432 database lore when LORE_TEST_DATABASE=1 names nothing else", () => {
    expect(testDatabase({ LORE_TEST_DATABASE: "1" }).config).toEqual({
      host: "localhost",
      port: 5432,
      database: "lore",
      user: "lore",
      password: "lore",
    });
  });

  it("opts in for PGDATABASE=lore_test without LORE_TEST_DATABASE", () => {
    const db = testDatabase({ PGDATABASE: "lore_test" });

    expect(db.skipReason).toBe("");
    expect(db.config.database).toBe("lore_test");
  });
});

describe("probeTestDatabase", () => {
  it("answers the opt-in reason without running the probe when the environment did not opt in", async () => {
    const probe = vi.fn(async () => ({ ok: true, why: "" }));

    const result = await probeTestDatabase(testDatabase({}), probe);

    expect(result).toEqual({ ok: false, why: NO_TEST_DATABASE_REASON });
    expect(probe).not.toHaveBeenCalled();
  });

  it("answers the probe's own finding when LORE_TEST_DATABASE=1", async () => {
    const result = await probeTestDatabase(
      testDatabase({ LORE_TEST_DATABASE: "1" }),
      async () => ({ ok: false, why: "lore.repos is absent" }),
    );

    expect(result).toEqual({ ok: false, why: "lore.repos is absent" });
  });
});

describe("requireTestDatabase", () => {
  it("refuses LORE_DB_NAME=lore without LORE_TEST_DATABASE=1, naming the opt-in", () => {
    expect(() =>
      requireTestDatabase({ LORE_DB_NAME: "lore" }, "LORE_DB_NAME"),
    ).toThrow(
      new Error(
        "no test database: set LORE_TEST_DATABASE=1 (or a LORE_DB_NAME ending in _test) to run this suite",
      ),
    );
  });

  it("accepts LORE_TEST_DATABASE=1 and a LORE_DB_NAME ending in _test", () => {
    expect(
      [
        () => requireTestDatabase({ LORE_TEST_DATABASE: "1" }, "LORE_DB_NAME"),
        () =>
          requireTestDatabase({ LORE_DB_NAME: "lore_test" }, "LORE_DB_NAME"),
      ].map((check) => check()),
    ).toEqual([undefined, undefined]);
  });
});

function fakeClientClass(database: string) {
  const realConnect = vi.fn<(...connectArgs: unknown[]) => string>(
    () => "connected",
  );

  class FakeClient {
    readonly host = "127.0.0.1";
    readonly port = 5432;
    readonly database = database;
    connect(...connectArgs: unknown[]): unknown {
      return realConnect(...connectArgs);
    }
  }

  return { FakeClient, realConnect };
}

describe("refuseConnectionsWithoutTestDatabase", () => {
  it("rejects a promise-style connect to database lore without opening it when the environment did not opt in", async () => {
    const { FakeClient, realConnect } = fakeClientClass("lore");

    refuseConnectionsWithoutTestDatabase(FakeClient, {});

    await expect(new FakeClient().connect()).rejects.toThrow(
      "no test database: refused a Postgres connection to 127.0.0.1:5432/lore; set LORE_TEST_DATABASE=1 (or name a database ending in _test) to let tests connect",
    );
    expect(realConnect).not.toHaveBeenCalled();
  });

  it("hands the refusal to a connect callback, as pg.Pool passes one", async () => {
    const { FakeClient } = fakeClientClass("lore");

    refuseConnectionsWithoutTestDatabase(FakeClient, {});
    const refusal = await new Promise<Error>((resolve) => {
      new FakeClient().connect(resolve);
    });

    expect(refusal.message).toMatch(/^no test database: refused/);
  });

  it("opens the connection when LORE_TEST_DATABASE=1 or the client names a _test database", () => {
    const optedIn = fakeClientClass("lore");
    const testNamed = fakeClientClass("lore_test");

    refuseConnectionsWithoutTestDatabase(optedIn.FakeClient, {
      LORE_TEST_DATABASE: "1",
    });
    refuseConnectionsWithoutTestDatabase(testNamed.FakeClient, {});

    expect([
      new optedIn.FakeClient().connect(),
      new testNamed.FakeClient().connect(),
    ]).toEqual(["connected", "connected"]);
  });

  it("refuses a client configured for database lore even when PGDATABASE names a _test database", async () => {
    const { FakeClient } = fakeClientClass("lore");

    refuseConnectionsWithoutTestDatabase(FakeClient, {
      PGDATABASE: "lore_test",
    });

    await expect(new FakeClient().connect()).rejects.toThrow(
      /^no test database: refused/,
    );
  });

  it("wraps a client class once when the setup file runs for every test file", async () => {
    const { FakeClient, realConnect } = fakeClientClass("lore");

    refuseConnectionsWithoutTestDatabase(FakeClient, {
      LORE_TEST_DATABASE: "1",
    });
    refuseConnectionsWithoutTestDatabase(FakeClient, {});
    new FakeClient().connect();

    expect(realConnect).toHaveBeenCalledTimes(1);
  });
});

describe("the vitest setup's connection guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses a real pg client in this workspace that names database lore without the opt-in", async () => {
    vi.stubEnv("LORE_TEST_DATABASE", "");
    const client = new pg.Client({
      host: "127.0.0.1",
      port: 9,
      database: "lore",
      user: "lore",
    });

    await expect(client.connect()).rejects.toThrow(
      /^no test database: refused a Postgres connection to 127\.0\.0\.1:9\/lore/,
    );
  });
});
