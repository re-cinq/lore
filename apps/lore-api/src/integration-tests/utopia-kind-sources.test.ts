import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import {
  deleteKindSource,
  kindSourceFor,
  kindSourceIdsFor,
  saveKindSource,
  type MirrorKind,
} from "../outbound/utopia/kind-sources.js";
import {
  memorySourceFor,
  memorySourceIdsFor,
  saveMemorySource,
} from "../outbound/utopia/memory-sources.js";
import {
  openPushKey,
  openPushKeys,
  pushKeySealingKey,
  resetPushKeySealing,
  sealPushKey,
  sealPushKeys,
  startSealingNewPushKeys,
} from "../outbound/utopia/push-keys.js";

const CIPHER_KEY = "0123456789abcdef".repeat(4);
const OTHER_KEY = "fedcba9876543210".repeat(4);
const FIXTURES = "it-kinds/%";
const BYSTANDERS = "it-bystanders/%";

const inKb1 = (repo: string, kind: MirrorKind) => ({
  repo,
  kind,
  kbId: "kb-1",
});

describe("lore.utopia_kind_sources", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await clearRows(pool, FIXTURES);
    await clearRows(pool, BYSTANDERS);
  });

  afterAll(async () => {
    await clearRows(pool, FIXTURES);
    await clearRows(pool, BYSTANDERS);
    await pool?.query("DELETE FROM lore.repos WHERE owner = 'it-kinds'");
    await pool?.end();
  });

  it("reads the docs source saved for it-kinds/Lore back as it-kinds/lore, and a second save replaces its id and key", async () => {
    const first = {
      repo: "it-kinds/Lore",
      kind: "docs" as const,
      kbId: "kb-1",
    };

    await saveKindSource(pool, first, { id: "src-1", key: "utp_old" });
    await saveKindSource(pool, first, { id: "src-2", key: "utp_new" });

    expect({
      read: await kindSourceFor(pool, inKb1("it-kinds/lore", "docs")),
      missing: await kindSourceFor(pool, inKb1("it-kinds/ghost", "docs")),
    }).toEqual({
      read: { id: "src-2", key: "utp_new" },
      missing: null,
    });
  });

  it("keeps the github and test-coverage sources of it-kinds/both apart, each under its own key", async () => {
    const base = { repo: "it-kinds/both", kbId: "kb-1" };

    await saveKindSource(
      pool,
      { ...base, kind: "github" },
      {
        id: "src-g",
        key: "utp_g",
      },
    );
    await saveKindSource(
      pool,
      { ...base, kind: "test-coverage" },
      {
        id: "src-t",
        key: "utp_t",
      },
    );

    expect({
      github: await kindSourceFor(pool, inKb1("it-kinds/both", "github")),
      coverage: await kindSourceFor(
        pool,
        inKb1("it-kinds/both", "test-coverage"),
      ),
      commits: await kindSourceFor(pool, inKb1("it-kinds/both", "git-history")),
    }).toEqual({
      github: { id: "src-g", key: "utp_g" },
      coverage: { id: "src-t", key: "utp_t" },
      commits: null,
    });
  });

  it("keeps the issues, pull-requests and releases sources of it-kinds/split and forgets only its github one after deleteKindSource", async () => {
    const base = { repo: "it-kinds/split", kbId: "kb-1" };

    for (const kind of [
      "github",
      "issues",
      "pull-requests",
      "releases",
    ] as const) {
      await saveKindSource(
        pool,
        { ...base, kind },
        { id: `src-${kind}`, key: "utp_k" },
      );
    }
    await deleteKindSource(pool, "it-kinds/Split", "github");

    expect({
      github: await kindSourceFor(pool, inKb1("it-kinds/split", "github")),
      kept: await Promise.all(
        (["issues", "pull-requests", "releases"] as const).map(
          async (kind) =>
            (await kindSourceFor(pool, inKb1("it-kinds/split", kind)))?.id,
        ),
      ),
    }).toEqual({
      github: null,
      kept: ["src-issues", "src-pull-requests", "src-releases"],
    });
  });

  it("refuses a kind outside docs, test-coverage, git-history, github, issues, pull-requests and releases", async () => {
    await expect(
      pool.query(
        `INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key)
         VALUES ('it-kinds/bad', 'code', 'kb-1', 'src-1', 'utp_k')`,
      ),
    ).rejects.toThrow(/utopia_kind_sources_kind_check/);
  });

  it("grants lore every privilege and lore_ui none", async () => {
    const { rows } = await pool.query<{ lore: boolean; ui: boolean | null }>(
      `SELECT has_table_privilege('lore', 'lore.utopia_kind_sources', 'SELECT') AS lore,
              (SELECT has_table_privilege('lore_ui', 'lore.utopia_kind_sources', 'SELECT')
                 WHERE EXISTS (SELECT FROM pg_roles WHERE rolname = 'lore_ui')) AS ui`,
    );

    expect(rows[0]).toMatchObject({ lore: true, ui: false });
  });

  it("names the docs source in the settings of a repo set up before, leaves other settings and a repo with no utopia block alone, and does so again unchanged", async () => {
    await pool.query(
      `INSERT INTO lore.repos (owner, name, full_name, onboarding_pr_merged, settings) VALUES
         ('it-kinds', 'set', 'it-kinds/set', true, '{"auto_review": true, "utopia": {"kb_id": "kb-1", "source_id": "src-1"}}'),
         ('it-kinds', 'bare', 'it-kinds/bare', true, '{"auto_review": true}')`,
    );

    for (const repo of ["it-kinds/Set", "it-kinds/bare"]) {
      await saveKindSource(
        pool,
        { repo, kind: "docs", kbId: "kb-1" },
        { id: "src-docs", key: "utp_d" },
      );
    }
    const migration = readFileSync(
      new URL(
        "../../../../deploy/chart/charts/ui-helm/migrations/0115_utopia_docs_source_id.sql",
        import.meta.url,
      ),
      "utf-8",
    );

    await pool.query(migration);
    await pool.query(migration);
    const { rows } = await pool.query<{ full_name: string; settings: unknown }>(
      "SELECT full_name, settings FROM lore.repos WHERE owner = 'it-kinds' ORDER BY full_name",
    );

    expect(rows).toEqual([
      { full_name: "it-kinds/bare", settings: { auto_review: true } },
      {
        full_name: "it-kinds/set",
        settings: {
          auto_review: true,
          utopia: {
            kb_id: "kb-1",
            source_id: "src-1",
            docs_source_id: "src-docs",
          },
        },
      },
    ]);
  });

  it("makes the old lore source the test-coverage source of every repo set up under it, replacing a newer test-coverage source and leaving its docs source alone, and again changes nothing", async () => {
    await pool.query(
      `INSERT INTO lore.utopia_sources (repo, kb_id, source_id, source_key) VALUES
         ('it-kinds/old', 'kb-1', 'src-old', 'utp_old'),
         ('it-kinds/newer', 'kb-2', 'src-lore', 'utp_lore')`,
    );
    await saveKindSource(
      pool,
      { repo: "it-kinds/newer", kind: "test-coverage", kbId: "kb-2" },
      { id: "src-new-cov", key: "utp_new_cov" },
    );
    await saveKindSource(
      pool,
      { repo: "it-kinds/newer", kind: "docs", kbId: "kb-2" },
      { id: "src-docs", key: "utp_docs" },
    );
    const migration = readFileSync(
      new URL(
        "../../../../deploy/chart/charts/ui-helm/migrations/0116_utopia_test_coverage_is_the_lore_source.sql",
        import.meta.url,
      ),
      "utf-8",
    );

    await pool.query(migration);
    await pool.query(migration);
    const { rows } = await pool.query(
      `SELECT repo, kind, kb_id AS "kbId", source_id AS id, source_key AS key
         FROM lore.utopia_kind_sources WHERE repo LIKE 'it-kinds/%' ORDER BY repo, kind`,
    );

    expect(
      rows.filter((row) =>
        ["it-kinds/old", "it-kinds/newer"].includes(row.repo),
      ),
    ).toEqual([
      {
        repo: "it-kinds/newer",
        kind: "docs",
        kbId: "kb-2",
        id: "src-docs",
        key: "utp_docs",
      },
      {
        repo: "it-kinds/newer",
        kind: "test-coverage",
        kbId: "kb-2",
        id: "src-lore",
        key: "utp_lore",
      },
      {
        repo: "it-kinds/old",
        kind: "test-coverage",
        kbId: "kb-1",
        id: "src-old",
        key: "utp_old",
      },
    ]);
  });

  it("stores the docs source of it-kinds/sealed with its push key sealed, not as utp_secret, and reads utp_secret back under the same key", async () => {
    await saveKindSource(
      pool,
      { repo: "it-kinds/sealed", kind: "docs", kbId: "kb-1" },
      { id: "src-s", key: "utp_secret" },
      CIPHER_KEY,
    );
    const { rows } = await pool.query<{ key: string }>(
      "SELECT source_key AS key FROM lore.utopia_kind_sources WHERE repo = 'it-kinds/sealed'",
    );

    expect(rows.map(({ key }) => key)).toEqual([
      expect.stringMatching(/^v1:[\w-]+:[\w-]+:[\w-]+$/),
    ]);
    expect(rows[0].key).not.toContain("secret");
    expect(
      await kindSourceFor(pool, inKb1("it-kinds/sealed", "docs"), CIPHER_KEY),
    ).toEqual({ id: "src-s", key: "utp_secret" });
  });

  it("stores the memories source of it-kinds/sealed with its push key sealed and reads utp_mem back under the same key", async () => {
    await saveMemorySource(
      pool,
      {
        base: "it-kinds/sealed",
        kind: "memories",
        kbId: "kb-1",
        sourceId: "src-m",
        key: "utp_mem",
      },
      CIPHER_KEY,
    );
    const { rows } = await pool.query<{ key: string }>(
      "SELECT source_key AS key FROM lore.utopia_memory_sources WHERE base = 'it-kinds/sealed'",
    );

    expect(rows[0].key).toMatch(/^v1:/);
    expect(
      await memorySourceFor(
        pool,
        { base: "it-kinds/sealed", kind: "memories", kbId: "kb-1" },
        CIPHER_KEY,
      ),
    ).toEqual({ id: "src-m", key: "utp_mem", cursor: null });
  });

  it("reads the push key of a row stored in plain text before keys were sealed as it is, under the token encryption key", async () => {
    await pool.query(
      `INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key)
       VALUES ('it-kinds/legacy', 'docs', 'kb-1', 'src-l', 'utp_legacy')`,
    );

    expect(
      await kindSourceFor(pool, inKb1("it-kinds/legacy", "docs"), CIPHER_KEY),
    ).toEqual({ id: "src-l", key: "utp_legacy" });
  });

  it("seals the plain push keys of kind, memory and old lore sources, leaves a sealed one as it was, and a second run seals nothing", async () => {
    await pool.query(
      `INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key)
       VALUES ('it-kinds/plain', 'docs', 'kb-1', 'src-p', 'utp_plain')`,
    );
    await pool.query(
      `INSERT INTO lore.utopia_memory_sources (base, kind, kb_id, source_id, source_key)
       VALUES ('it-kinds/plain', 'episodes', 'kb-1', 'src-e', 'utp_episodes')`,
    );
    await pool.query(
      `INSERT INTO lore.utopia_sources (repo, kb_id, source_id, source_key)
       VALUES ('it-kinds/plain', 'kb-1', 'src-lore', 'utp_lore')`,
    );
    await saveKindSource(
      pool,
      { repo: "it-kinds/plain", kind: "test-coverage", kbId: "kb-1" },
      { id: "src-t", key: "utp_t" },
      CIPHER_KEY,
    );
    const before = await repoKeys(pool, "it-kinds/plain");

    await sealPushKeys(pool, CIPHER_KEY, FIXTURES);
    const once = await repoKeys(pool, "it-kinds/plain");
    const again = await sealPushKeys(pool, CIPHER_KEY, FIXTURES);

    expect(Object.values(once).filter((key) => !key.startsWith("v1:"))).toEqual(
      [],
    );
    expect({
      opened: Object.fromEntries(
        Object.entries(once).map(([slot, key]) => [
          slot,
          openPushKey(key, CIPHER_KEY),
        ]),
      ),
      coverage: once["kind:test-coverage"],
    }).toEqual({
      opened: {
        "kind:docs": "utp_plain",
        "kind:test-coverage": "utp_t",
        "memory:episodes": "utp_episodes",
        lore: "utp_lore",
      },
      coverage: before["kind:test-coverage"],
    });
    expect({ again, keys: await repoKeys(pool, "it-kinds/plain") }).toEqual({
      again: 0,
      keys: once,
    });
  });

  it("opens the sealed push keys of kind, memory and old lore sources back to plain text, leaves a plain one as it was, and a second run opens nothing", async () => {
    await pool.query(
      `INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key)
       VALUES ('it-kinds/back', 'docs', 'kb-1', 'src-d', $1),
              ('it-kinds/back', 'issues', 'kb-1', 'src-i', 'utp_issues')`,
      [sealPushKey("utp_docs", CIPHER_KEY)],
    );
    await pool.query(
      `INSERT INTO lore.utopia_memory_sources (base, kind, kb_id, source_id, source_key)
       VALUES ('it-kinds/back', 'memories', 'kb-1', 'src-m', $1)`,
      [sealPushKey("utp_memories", CIPHER_KEY)],
    );
    await pool.query(
      `INSERT INTO lore.utopia_sources (repo, kb_id, source_id, source_key)
       VALUES ('it-kinds/back', 'kb-1', 'src-lore', $1)`,
      [sealPushKey("utp_lore", CIPHER_KEY)],
    );

    await openPushKeys(pool, CIPHER_KEY, FIXTURES);
    const once = await repoKeys(pool, "it-kinds/back");
    const again = await openPushKeys(pool, CIPHER_KEY, FIXTURES);

    expect({ again, keys: once }).toEqual({
      again: 0,
      keys: {
        "kind:docs": "utp_docs",
        "kind:issues": "utp_issues",
        "memory:memories": "utp_memories",
        lore: "utp_lore",
      },
    });
    expect(await repoKeys(pool, "it-kinds/back")).toEqual(once);
  });

  it("reads the ids of a sealed kind source and a sealed memory source without their keys, where opening the key under another key fails", async () => {
    await saveKindSource(
      pool,
      { repo: "it-kinds/ids", kind: "issues", kbId: "kb-1" },
      { id: "src-i", key: "utp_i" },
      CIPHER_KEY,
    );
    await saveMemorySource(
      pool,
      {
        base: "it-kinds/ids",
        kind: "episodes",
        kbId: "kb-1",
        sourceId: "src-e",
        key: "utp_e",
      },
      CIPHER_KEY,
    );

    expect({
      kind: await kindSourceIdsFor(pool, "it-kinds/ids", "issues"),
      memory: await memorySourceIdsFor(pool, "it-kinds/ids", "episodes"),
    }).toEqual({
      kind: { id: "src-i", kbId: "kb-1" },
      memory: { id: "src-e", kbId: "kb-1" },
    });
    await expect(
      kindSourceFor(pool, inKb1("it-kinds/ids", "issues"), OTHER_KEY),
    ).rejects.toThrow(/unable to authenticate data/i);
  });

  it("fails the sealing pass within its lock timeout while another transaction holds a row, and leaves the row plain", async () => {
    await pool.query(
      `INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key)
       VALUES ('it-kinds/locked', 'docs', 'kb-1', 'src-x', 'utp_locked')`,
    );
    const holder = await pool.connect();

    await holder.query("BEGIN");
    await holder.query(
      "SELECT 1 FROM lore.utopia_kind_sources WHERE repo = 'it-kinds/locked' FOR UPDATE",
    );
    const sealing = sealPushKeys(pool, OTHER_KEY, FIXTURES).catch(
      (err: Error) => err,
    );
    const outcome = await sealing;

    await holder.query("ROLLBACK");
    holder.release();

    expect(String(outcome)).toMatch(/lock timeout/i);
    expect(await repoKeys(pool, "it-kinds/locked")).toEqual({
      "kind:docs": "utp_locked",
    });
  });

  it("stores a source written before sealing has started plain, seals it in the pass that follows, and seals a source written after it at once", async () => {
    const env = { LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY };
    const save = (kind: "docs" | "issues", key: string) =>
      saveKindSource(
        pool,
        { repo: "it-kinds/window", kind, kbId: "kb-1" },
        { id: `src-${kind}`, key },
        pushKeySealingKey(env),
      );

    resetPushKeySealing();
    await save("docs", "utp_window");
    const during = await repoKeys(pool, "it-kinds/window");

    startSealingNewPushKeys();
    await sealPushKeys(pool, CIPHER_KEY, FIXTURES);
    await save("issues", "utp_after");
    const after = await repoKeys(pool, "it-kinds/window");

    resetPushKeySealing();

    expect(during).toEqual({ "kind:docs": "utp_window" });
    expect(
      Object.values(after).filter((key) => !key.startsWith("v1:")),
    ).toEqual([]);
    expect(
      Object.fromEntries(
        Object.entries(after).map(([slot, key]) => [
          slot,
          openPushKey(key, CIPHER_KEY),
        ]),
      ),
    ).toEqual({ "kind:docs": "utp_window", "kind:issues": "utp_after" });
  });

  it("keeps a source saved while the sealing pass runs, between its read and its update, instead of sealing the key it replaced", async () => {
    const repo = { repo: "it-kinds/race", kind: "docs" as const, kbId: "kb-1" };

    await saveKindSource(pool, repo, { id: "src-old", key: "utp_race_old" });
    const racing = racingPool(pool, "utp_race_old", () =>
      saveKindSource(pool, repo, { id: "src-new", key: "utp_race_new" }),
    );

    await sealPushKeys(racing, CIPHER_KEY, FIXTURES);
    const { rows } = await pool.query(
      `SELECT source_id AS id, source_key AS key
         FROM lore.utopia_kind_sources WHERE repo = 'it-kinds/race'`,
    );

    expect(rows).toEqual([{ id: "src-new", key: "utp_race_new" }]);
  });

  it("seals and opens only the rows of the owners it names, leaving the plain and sealed keys of it-bystanders as they were", async () => {
    await insertKeys(pool, "it-kinds/scoped", "utp_shared");
    await insertKeys(pool, "it-bystanders/plain", "utp_shared");
    await insertKeys(
      pool,
      "it-bystanders/sealed",
      sealPushKey("utp_sealed", CIPHER_KEY),
    );
    const before = await ownerKeys(pool, BYSTANDERS);

    await sealPushKeys(pool, CIPHER_KEY, FIXTURES);
    const sealed = await repoKeys(pool, "it-kinds/scoped");

    await openPushKeys(pool, CIPHER_KEY, FIXTURES);

    expect(Object.values(sealed).map((key) => key.slice(0, 3))).toEqual([
      "v1:",
      "v1:",
      "v1:",
    ]);
    expect(await ownerKeys(pool, BYSTANDERS)).toEqual(before);
    expect(Object.keys(before).sort()).toEqual([
      "kind:it-bystanders/plain",
      "kind:it-bystanders/sealed",
      "lore:it-bystanders/plain",
      "lore:it-bystanders/sealed",
      "memory:it-bystanders/plain",
      "memory:it-bystanders/sealed",
    ]);
  });

  it("answers no kind or memory source for it-kinds/moved in kb-2 while its stored ones in kb-1 hold keys it cannot open", async () => {
    const moved = { repo: "it-kinds/moved", kind: "docs" as const };

    await saveKindSource(pool, { ...moved, kbId: "kb-1" }, KEPT, CIPHER_KEY);
    await saveMemorySource(
      pool,
      { base: moved.repo, kind: "memories", kbId: "kb-1", ...KEPT_MEMORY },
      CIPHER_KEY,
    );
    const found = {
      kind: await kindSourceFor(pool, { ...moved, kbId: "kb-2" }, OTHER_KEY),
      memory: await memorySourceFor(
        pool,
        { base: moved.repo, kind: "memories", kbId: "kb-2" },
        OTHER_KEY,
      ),
    };

    expect(found).toEqual({ kind: null, memory: null });
    await expect(
      kindSourceFor(pool, { ...moved, kbId: "kb-1" }, OTHER_KEY),
    ).rejects.toThrow(/unable to authenticate data/i);
  });

  it("keeps a kind and a memory key read in plain text before sealing has started, and seals them where they are stored at their first read after", async () => {
    const late = { repo: "it-kinds/late", kind: "docs" as const, kbId: "kb-1" };
    const lateMemory = { base: late.repo, kind: "episodes" as const };

    resetPushKeySealing();
    await saveKindSource(pool, late, KEPT);
    await saveMemorySource(pool, {
      ...lateMemory,
      kbId: "kb-1",
      ...KEPT_MEMORY,
    });
    await kindSourceFor(pool, late, CIPHER_KEY);
    await memorySourceFor(pool, { ...lateMemory, kbId: "kb-1" }, CIPHER_KEY);
    const before = await repoKeys(pool, late.repo);
    const read = {
      kind: await kindSourceFor(pool, late, CIPHER_KEY, CIPHER_KEY),
      memory: await memorySourceFor(
        pool,
        { ...lateMemory, kbId: "kb-1" },
        CIPHER_KEY,
        CIPHER_KEY,
      ),
    };
    const after = await repoKeys(pool, late.repo);

    expect(before).toEqual({
      "kind:docs": "utp_kept",
      "memory:episodes": "utp_kept",
    });
    expect(read).toEqual({
      kind: KEPT,
      memory: { id: "src-kept", key: "utp_kept", cursor: null },
    });
    expect(
      Object.values(after).map((key) => [
        key.slice(0, 3),
        openPushKey(key, CIPHER_KEY),
      ]),
    ).toEqual([
      ["v1:", "utp_kept"],
      ["v1:", "utp_kept"],
    ]);
  });

  it("answers the plain key it read within its lock timeout while another transaction holds the row, logs one utopia line, and leaves the row plain", async () => {
    const held = { repo: "it-kinds/held", kind: "docs" as const, kbId: "kb-1" };

    await saveKindSource(pool, held, KEPT);
    const holder = await pool.connect();

    await holder.query("BEGIN");
    await holder.query(
      "SELECT 1 FROM lore.utopia_kind_sources WHERE repo = 'it-kinds/held' FOR UPDATE",
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const read = await kindSourceFor(pool, held, CIPHER_KEY, CIPHER_KEY);
    const lines = logged.mock.calls.map(([line]) => String(line));

    await holder.query("ROLLBACK");
    holder.release();

    logged.mockRestore();

    expect(read).toEqual(KEPT);
    expect(lines).toEqual([
      "[utopia] sealing a push key read in plain text failed, the next boot seals it:",
    ]);
    expect(await repoKeys(pool, held.repo)).toEqual({
      "kind:docs": "utp_kept",
    });
  }, 10_000);
});

const KEPT = { id: "src-kept", key: "utp_kept" };

const KEPT_MEMORY = { sourceId: "src-kept", key: "utp_kept" };

async function insertKeys(
  pool: pg.Pool,
  owner: string,
  key: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key)
     VALUES ($1, 'docs', 'kb-1', 'src-d', $2)`,
    [owner, key],
  );
  await pool.query(
    `INSERT INTO lore.utopia_memory_sources (base, kind, kb_id, source_id, source_key)
     VALUES ($1, 'memories', 'kb-1', 'src-m', $2)`,
    [owner, key],
  );
  await pool.query(
    `INSERT INTO lore.utopia_sources (repo, kb_id, source_id, source_key)
     VALUES ($1, 'kb-1', 'src-lore', $2)`,
    [owner, key],
  );
}

async function ownerKeys(
  pool: pg.Pool,
  pattern: string,
): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ slot: string; key: string }>(
    `SELECT 'kind:' || repo AS slot, source_key AS key
       FROM lore.utopia_kind_sources WHERE repo LIKE $1
     UNION ALL
     SELECT 'memory:' || base, source_key
       FROM lore.utopia_memory_sources WHERE base LIKE $1
     UNION ALL
     SELECT 'lore:' || repo, source_key FROM lore.utopia_sources WHERE repo LIKE $1`,
    [pattern],
  );

  return Object.fromEntries(rows.map(({ slot, key }) => [slot, key]));
}

async function clearRows(pool: pg.Pool, pattern: string): Promise<void> {
  await pool.query("DELETE FROM lore.utopia_sources WHERE repo LIKE $1", [
    pattern,
  ]);
  await pool.query("DELETE FROM lore.utopia_kind_sources WHERE repo LIKE $1", [
    pattern,
  ]);
  await pool.query(
    "DELETE FROM lore.utopia_memory_sources WHERE base LIKE $1",
    [pattern],
  );
}

async function repoKeys(
  pool: pg.Pool,
  repo: string,
): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ slot: string; key: string }>(
    `SELECT 'kind:' || kind AS slot, source_key AS key
       FROM lore.utopia_kind_sources WHERE repo = $1
     UNION ALL
     SELECT 'memory:' || kind, source_key
       FROM lore.utopia_memory_sources WHERE base = $1
     UNION ALL
     SELECT 'lore', source_key FROM lore.utopia_sources WHERE repo = $1`,
    [repo],
  );

  return Object.fromEntries(rows.map(({ slot, key }) => [slot, key]));
}

function racingPool(
  pool: pg.Pool,
  stored: string,
  meanwhile: () => Promise<unknown>,
): pg.Pool {
  let raced = false;
  const connect = async () => {
    const client = await pool.connect();
    const query = async (sql: string, params?: unknown[]) => {
      if (!raced && sql.startsWith("UPDATE") && params?.[0] === stored) {
        raced = true;
        await meanwhile();
      }

      return client.query(sql, params);
    };

    return { query, release: () => client.release() };
  };

  return { connect } as unknown as pg.Pool;
}
