import { enforceTrue } from "./enforce.js";

/** The Postgres a database-backed test may write to. Such suites DELETE and TRUNCATE, so the database at localhost:5432 a developer runs Lore on is never used by default: the environment opts in with LORE_TEST_DATABASE=1 or a PGDATABASE ending in `_test`, and otherwise the suite skips with the reason. */

export const TEST_DATABASE_OPT_IN = "LORE_TEST_DATABASE";

export const NO_TEST_DATABASE_REASON = `no test database: set ${TEST_DATABASE_OPT_IN}=1 (or a PGDATABASE ending in _test) to run this suite against PGHOST/PGPORT`;

export interface TestPgConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
}

export interface TestDatabase {
  /** Where the suite connects. Without the opt-in it names a reserved `.invalid` host, so a suite that connects anyway fails instead of reaching a real database. */
  readonly config: TestPgConfig;
  /** Empty when the suite may use the database, else the one line it skips with. */
  readonly skipReason: string;
}

const UNREACHABLE: TestPgConfig = {
  host: "no-test-database.invalid",
  port: 5432,
  database: "lore_test",
  user: "lore",
  password: "lore",
};

export function testDatabase(
  env: NodeJS.ProcessEnv = process.env,
): TestDatabase {
  return optedIn(env)
    ? { config: configFrom(env), skipReason: "" }
    : { config: UNREACHABLE, skipReason: NO_TEST_DATABASE_REASON };
}

/** What a suite's own probe found: whether the database is usable, and why not. */
export interface DatabaseProbe {
  readonly ok: boolean;
  readonly why: string;
}

/** Runs the suite's probe only when the environment opted in; otherwise the suite is not usable for the opt-in reason and nothing connects. */
export async function probeTestDatabase(
  db: TestDatabase,
  probe: () => Promise<DatabaseProbe>,
): Promise<DatabaseProbe> {
  return db.skipReason === "" ? probe() : { ok: false, why: db.skipReason };
}

/** The same opt-in for a suite that names its database in another variable (lore-api's integration suite reads LORE_DB_*): it refuses to start, before any pool opens, unless the environment opted in. */
export function requireTestDatabase(
  env: NodeJS.ProcessEnv,
  databaseVariable: string,
): void {
  enforceTrue(
    optedIn(env, databaseVariable),
    Error,
    `no test database: set ${TEST_DATABASE_OPT_IN}=1 (or a ${databaseVariable} ending in _test) to run this suite`,
  );
}

/** The part of a pg `Client` the connection guard reads and wraps. */
export interface PgClientLike {
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
}

type PgConnect = (this: PgClientLike, ...connectArgs: unknown[]) => unknown;

/** A pg `Client` class: `pg.Pool` opens every connection through its `connect`. */
export interface PgClientClass {
  prototype: { connect: PgConnect };
}

const GUARDED = Symbol.for("lore.test-database.connection-guard");

/** The backstop under every database-backed test, installed by each workspace's vitest setup: a pg client opens no connection unless the environment opted in or the client names a `_test` database, and fails at once with the opt-in reason instead, so a test that builds its own Pool (with pg's localhost:5432 default or a hard-coded host) never reaches a developer's database. */
export function refuseConnectionsWithoutTestDatabase(
  clientClass: PgClientClass,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const proto = clientClass.prototype as PgClientClass["prototype"] & {
    [GUARDED]?: true;
  };

  if (proto[GUARDED]) {
    return;
  }
  const connect = proto.connect;

  proto.connect = function guardedConnect(this: PgClientLike, ...connectArgs) {
    return mayConnect(this, env)
      ? connect.apply(this, connectArgs)
      : refuseConnection(this, connectArgs);
  };
  proto[GUARDED] = true;
}

function mayConnect(client: PgClientLike, env: NodeJS.ProcessEnv): boolean {
  // Only the explicit opt-in or the client's own database name count here: a _test name in PGDATABASE says nothing about a client configured for another database.
  return (
    env[TEST_DATABASE_OPT_IN] === "1" ||
    (client.database ?? "").endsWith("_test")
  );
}

/** Fails the way pg fails an unreachable server: through the callback when one is given, else as a rejected promise. */
function refuseConnection(
  client: PgClientLike,
  connectArgs: unknown[],
): Promise<never> | undefined {
  const refusal = new Error(
    `no test database: refused a Postgres connection to ${client.host}:${client.port}/${client.database}; set ${TEST_DATABASE_OPT_IN}=1 (or name a database ending in _test) to let tests connect`,
  );
  const callback = connectArgs.find((arg) => typeof arg === "function") as
    ((error: Error) => void) | undefined;

  if (callback === undefined) {
    return Promise.reject(refusal);
  }
  process.nextTick(() => callback(refusal));

  return undefined;
}

function optedIn(
  env: NodeJS.ProcessEnv,
  databaseVariable = "PGDATABASE",
): boolean {
  return (
    env[TEST_DATABASE_OPT_IN] === "1" ||
    (env[databaseVariable] ?? "").endsWith("_test")
  );
}

function configFrom(env: NodeJS.ProcessEnv): TestPgConfig {
  return {
    host: env.PGHOST ?? "localhost",
    port: Number(env.PGPORT ?? 5432),
    database: env.PGDATABASE ?? "lore",
    user: env.PGUSER ?? "lore",
    password: env.PGPASSWORD ?? "lore",
  };
}
