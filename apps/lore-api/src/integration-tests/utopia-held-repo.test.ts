import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createServer, type Server } from "node:http";
import pg from "pg";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { LORE_ONTOLOGY_VERSION } from "@re-cinq/lore-shared/lore-ontology.js";
import { enforceRepoHeld } from "../transport/routes/repos/utopia/setup.js";
import {
  clearUtopiaCursors,
  markUtopiaBackfilled,
  saveUtopiaCommitsHead,
  saveUtopiaDocsSourceId,
  saveUtopiaMirrorSettings,
} from "../outbound/utopia/sources.js";
import { repoKnowledgeBase } from "../work/utopia/repo-mirror.js";

const OWNER = "it-held";
const SETTLED = {
  kb_id: "kb-held",
  ontology_version: LORE_ONTOLOGY_VERSION,
  sources_extract_off: true,
  history_sources_split: true,
  commits_head: "c1",
};

describe("a repository Lore holds under another case than it is asked for", () => {
  let pool: pg.Pool;
  let utopia: Server;
  const utopiaCalls: string[] = [];
  const env: Record<string, string> = {};

  const insertRepo = (name: string, settings: unknown) =>
    pool.query(
      "INSERT INTO lore.repos (owner, name, full_name, settings) VALUES ($1, $2, $3, $4)",
      [OWNER, name, `${OWNER}/${name}`, JSON.stringify(settings)],
    );

  const settingsOf = async () => {
    const { rows } = await pool.query<{ full_name: string; settings: unknown }>(
      'SELECT full_name, settings FROM lore.repos WHERE owner = $1 ORDER BY full_name COLLATE "C"',
      [OWNER],
    );

    return rows;
  };

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    setPool(pool as never);
    utopia = createServer((req, res) => {
      utopiaCalls.push(`${req.method} ${req.url}`);
      res.writeHead(500).end();
    });
    await new Promise<void>((r) => utopia.listen(0, "127.0.0.1", r));
    const address = utopia.address() as { port: number };

    Object.assign(env, {
      UTOPIA_API_URL: `http://127.0.0.1:${address.port}`,
      UTOPIA_TOKEN: "utp_pat_lore",
      UTOPIA_WORKSPACE_ID: "ws-lore",
    });
    await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
    await insertRepo("Lore", { utopia: SETTLED });
    await insertRepo("Twin", { utopia: { ...SETTLED, kb_id: "kb-twin-1" } });
    await insertRepo("twin", { utopia: { ...SETTLED, kb_id: "kb-twin-2" } });
  });

  afterAll(async () => {
    await pool?.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
    setPool(null as never);
    await pool?.end();
    await new Promise<void>((r) => utopia.close(() => r()));
  });

  it("finds it-held/Lore and it-held/twin only by their exact names for an admin route, and refuses IT-HELD/lore, it-held/TWIN and a repo it does not hold", async () => {
    const outcome = (repo: string) =>
      enforceRepoHeld(pool, repo).then(
        () => "held",
        (error: { output?: { statusCode?: number } }) =>
          error.output?.statusCode,
      );

    expect({
      held: await outcome("it-held/Lore"),
      twin: await outcome("it-held/twin"),
      cased: await outcome("IT-HELD/lore"),
      casedTwin: await outcome("it-held/TWIN"),
      none: await outcome("it-held/none"),
    }).toEqual({
      held: "held",
      twin: "held",
      cased: 404,
      casedTwin: 404,
      none: 404,
    });
  });

  it("answers kb-held for it-held/lore and kb-twin-2 for it-held/twin, whose exact row wins over its twin, without calling Utopia, and no knowledge base for it-held/TWIN, setting nothing up", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    utopiaCalls.length = 0;

    expect({
      held: await repoKnowledgeBase(pool, "it-held/lore", env),
      exactTwin: await repoKnowledgeBase(pool, "it-held/twin", env),
      twin: await repoKnowledgeBase(pool, "it-held/TWIN", env),
      calls: utopiaCalls,
      logged: warn.mock.calls.map(([line]) => line),
    }).toEqual({
      held: "kb-held",
      exactTwin: "kb-twin-2",
      twin: null,
      calls: [],
      logged: [
        "[utopia-mirror] it-held/TWIN: 2 repositories have this name apart only in case; it is not mirrored",
      ],
    });
    warn.mockRestore();
  });

  it("still tries the setup for it-held/none, which no row holds, as before this change, and stores nothing on a repo row", async () => {
    utopiaCalls.length = 0;
    const before = await settingsOf();
    const answer = await repoKnowledgeBase(pool, "it-held/none", env).then(
      (kbId) => kbId,
      () => "setup failed",
    );

    expect({
      answer,
      triedUtopia: utopiaCalls.length > 0,
      settings: await settingsOf(),
    }).toEqual({ answer: "setup failed", triedUtopia: true, settings: before });
  });

  it("writes the mirror settings, the cursors, the docs source and the backfill stamp asked for as IT-HELD/LORE to it-held/Lore, asked for as it-held/twin to that exact row, and none asked for as it-held/TWIN", async () => {
    const before = await settingsOf();

    for (const repo of ["IT-HELD/LORE", "it-held/TWIN", "it-held/twin"]) {
      await saveUtopiaMirrorSettings(pool, repo, {
        kb_id: "kb-held",
        ontology_version: 99,
      });
      await clearUtopiaCursors(pool, repo);
      await saveUtopiaCommitsHead(pool, repo, "c2");
      await saveUtopiaDocsSourceId(pool, repo, "src-docs");
      await markUtopiaBackfilled(pool, repo);
    }
    const { rows } = await pool.query<{ full_name: string }>(
      'SELECT full_name FROM lore.repos WHERE owner = $1 AND utopia_backfilled_at IS NOT NULL ORDER BY full_name COLLATE "C"',
      [OWNER],
    );

    expect({ settings: await settingsOf(), backfilled: rows }).toEqual({
      settings: [
        {
          full_name: "it-held/Lore",
          settings: {
            utopia: {
              ...SETTLED,
              ontology_version: 99,
              commits_head: "c2",
              docs_source_id: "src-docs",
            },
          },
        },
        before[1],
        {
          full_name: "it-held/twin",
          settings: {
            utopia: {
              ...SETTLED,
              kb_id: "kb-held",
              ontology_version: 99,
              commits_head: "c2",
              docs_source_id: "src-docs",
            },
          },
        },
      ],
      backfilled: [
        { full_name: "it-held/Lore" },
        { full_name: "it-held/twin" },
      ],
    });
  });
});
