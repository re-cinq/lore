import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PgMirroredDocRecords } from "@re-cinq/lore-shared/project/trace/mirrored-docs-pg.js";
import {
  mirroredDocPaths,
  pushedItemsFor,
  saveDocListing,
  savePushedItems,
} from "../outbound/utopia/pushed-items.js";

const migration = (name: string) =>
  readFileSync(
    new URL(
      `../../../../deploy/chart/charts/ui-helm/migrations/${name}`,
      import.meta.url,
    ),
    "utf-8",
  );

describe("lore.utopia_pushed_items", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await pool.query(migration("0123_utopia_pushed_items.sql"));
    await pool.query(migration("0146_utopia_pushed_items_doc_listing.sql"));
    await pool.query(
      "DELETE FROM lore.utopia_pushed_items WHERE repo LIKE 'it-pushed/%'",
    );
  });

  afterAll(async () => {
    await pool?.query(
      "DELETE FROM lore.utopia_pushed_items WHERE repo LIKE 'it-pushed/%'",
    );
    await pool?.end();
  });

  it("reads the ids saved for it-pushed/Lore back as it-pushed/lore, and a second save replaces them", async () => {
    await savePushedItems(pool, "it-pushed/Lore", "specs/a/spec.md", [
      "stmt:specs/a/spec.md#0000",
      "stmt:specs/a/spec.md#0001",
    ]);
    await savePushedItems(pool, "it-pushed/lore", "specs/a/spec.md", [
      "stmt:specs/a/spec.md#0000",
    ]);

    expect({
      saved: await pushedItemsFor(pool, "it-pushed/lore", "specs/a/spec.md"),
      other: await pushedItemsFor(pool, "it-pushed/lore", "specs/b/spec.md"),
    }).toEqual({ saved: ["stmt:specs/a/spec.md#0000"], other: [] });
  });

  it("lists it-pushed/lore's spec with its pill and keeps its ids, lists no code key, and drops the spec once it is listed as deleted", async () => {
    const records = new PgMirroredDocRecords(pool);
    const pill = { status: "draft" as const, label: "Draft" };

    await savePushedItems(pool, "it-pushed/lore", "specs/c/spec.md", [
      "stmt:specs/c/spec.md#0000",
    ]);
    await saveDocListing(pool, "it-pushed/Lore", "specs/c/spec.md", {
      kind: "spec",
      status: pill,
    });
    await savePushedItems(pool, "it-pushed/lore", "code:src/c.ts", [
      "code:src/c.ts",
    ]);
    const listed = await records.listed("spec", "IT-pushed/lore");

    await saveDocListing(pool, "it-pushed/lore", "specs/c/spec.md", null);

    expect({
      listed,
      ids: await pushedItemsFor(pool, "it-pushed/lore", "specs/c/spec.md"),
      after: await records.listed("spec", "it-pushed/lore"),
    }).toEqual({
      listed: [
        { repo: "it-pushed/lore", path: "specs/c/spec.md", status: pill },
      ],
      ids: ["stmt:specs/c/spec.md#0000"],
      after: [],
    });
  });

  it("names it-pushed/gone's listed README.md and the unlisted adrs/ADR-1.md still holding a statement, not its test key or an emptied unlisted doc", async () => {
    const pill = { status: "draft" as const, label: "Draft" };

    await saveDocListing(pool, "it-pushed/gone", "README.md", {
      kind: "doc",
      status: null,
    });
    await savePushedItems(pool, "it-pushed/gone", "adrs/ADR-1.md", [
      "stmt:adrs/ADR-1.md#s:fr1",
    ]);
    await saveDocListing(pool, "it-pushed/gone", "specs/x/spec.md", {
      kind: "spec",
      status: pill,
    });
    await saveDocListing(pool, "it-pushed/gone", "specs/x/spec.md", null);
    await savePushedItems(pool, "it-pushed/gone", "test:src/a.test.ts", [
      "test:src/a.test.ts",
    ]);

    expect(await mirroredDocPaths(pool, "IT-pushed/Gone")).toEqual([
      "README.md",
      "adrs/ADR-1.md",
    ]);
  });
});
