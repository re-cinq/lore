import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LoreClient } from "../../src/lore-client.js";
import { SeedSchema, startFakeLore } from "../../src/testing.js";
import { reportsTo, settledRun, startStation, startStudio } from "./studio.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SEED = SeedSchema.parse(
  JSON.parse(readFileSync(join(HERE, "seed.json"), "utf8")),
);
const LINE = "issue-summary/assembly-line.yaml";
const ENTERED = { repo: "acme/payments", issue_number: "412" };
const stops: Array<() => Promise<unknown>> = [];
const folders: string[] = [];

function packWith(edit: (line: string) => string): string {
  const pack = folder();

  cpSync(join(HERE, "pack"), pack, { recursive: true });
  writeFileSync(join(pack, LINE), edit(readFileSync(join(pack, LINE), "utf8")));

  return pack;
}

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "lore-sdk-studio-"));

  folders.push(made);

  return made;
}

interface Example {
  pack: string;
  line?: string;
  issue?: string;
  timeoutMs?: number;
  token?: (lore: { token: string }) => string;
}

async function runExample({
  pack,
  line = "issue-summary",
  issue = "412",
  timeoutMs = 3000,
  token = (lore) => lore.token,
}: Example) {
  const lore = await startFakeLore({ seed: SEED });
  const studio = await startStudio(pack);
  const floor = await reportsTo(studio.env.FLOOR_API_URL);
  const station = startStation({
    ...studio.env,
    FLOOR_API_URL: floor.url,
    LORE_API_URL: lore.url,
    LORE_TOKEN: token(lore),
  });

  stops.push(lore.close, studio.stop, station.stop, floor.stop);
  const run = await settledRun(
    studio,
    {
      line,
      workspace: folder(),
      entered: { ...ENTERED, issue_number: issue },
    },
    timeoutMs,
  );

  return {
    run,
    reports: floor.reports,
    issues: new LoreClient(lore).project("acme/payments").issues,
  };
}

describe("the quick guide's station in floor studio, against the fake Lore", () => {
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
    folders
      .splice(0)
      .forEach((made) =>
        rmSync(made, { recursive: true, maxRetries: 10, retryDelay: 100 }),
      );
  });

  it("claims its visit, files the summary of #412 as #413 in the fake Lore, reports success and the line finishes", async () => {
    const { run, issues } = await runExample({
      pack: packWith((line) => line),
      timeoutMs: 30_000,
    });
    const [visit] = run.visits;

    expect({
      ending: run.ending,
      report: visit.report,
      worker: typeof visit.answeredBy?.worker,
      summary: await issues.get(413),
    }).toEqual({
      ending: { outcome: "finished" },
      report: { outcome: "success", produced: { summary_issue: "413" } },
      worker: "string",
      summary: {
        number: 413,
        title: "Summary of #412: Retry webhooks",
        state: "open",
        url: null,
        body: "Stripe retries a webhook for 3 days",
      },
    });
  });

  it("fails, naming the unclaimed visit, when the line names the station summarise-issues, which no worker serves", async () => {
    const pack = packWith((line) =>
      line.replaceAll("summarise-issue", "summarise-issues"),
    );

    await expect(runExample({ pack })).rejects.toThrow(
      new Error(
        "the line did not settle: no worker reported the visit tagged station:summarise-issues",
      ),
    );
  });

  it("reports failed and the line ends failed for issue #9, which the fake Lore does not hold", async () => {
    const { run } = await runExample({
      pack: packWith((line) => line),
      issue: "9",
      timeoutMs: 30_000,
    });

    expect({ ending: run.ending, report: run.visits[0].report }).toEqual({
      ending: {
        outcome: "failed",
        reason:
          'AssemblyLine issue-summary: node "summarise" reported "failed"',
      },
      report: { outcome: "failed", error: "no issue #9 in acme/payments" },
    });
  });

  it("reports failed with the fake Lore's words, answered 401: invalid token, and files no summary for #412 when its token is one the fake Lore did not mint", async () => {
    const { run, reports, issues } = await runExample({
      pack: packWith((line) => line),
      token: () => "lore_fake_not_minted",
      timeoutMs: 30_000,
    });

    expect({
      ending: run.ending?.outcome,
      reports,
      summary: await issues.get(413).catch((error: unknown) => error),
    }).toMatchObject({
      ending: "failed",
      reports: [
        {
          outcome: "failed",
          error: expect.stringMatching(/answered 401: invalid token$/),
        },
      ],
      summary: { code: "not_found" },
    });
  });

  it("reports failed naming the issue for #9, which the fake Lore does not hold", async () => {
    const { reports } = await runExample({
      pack: packWith((line) => line),
      issue: "9",
      timeoutMs: 30_000,
    });

    expect(reports).toEqual([
      { outcome: "failed", error: "no issue #9 in acme/payments" },
    ]);
  });

  it("files a summary with an empty body for #411, which has none", async () => {
    const { run, issues } = await runExample({
      pack: packWith((line) => line),
      issue: "411",
      timeoutMs: 30_000,
    });

    expect({
      outcome: run.ending?.outcome,
      summary: await issues.get(413),
    }).toMatchObject({
      outcome: "finished",
      summary: { title: "Summary of #411: Rotate the signing keys", body: "" },
    });
  });

  it("fails at once, saying the studio closed the socket, when the studio stops while the line waits", async () => {
    const pack = packWith((line) =>
      line.replaceAll("summarise-issue", "summarise-issues"),
    );
    const studio = await startStudio(pack);

    stops.push(studio.stop);
    const start = {
      line: "issue-summary",
      workspace: folder(),
      entered: ENTERED,
    };
    const settled = settledRun(studio, start, 30_000);

    setTimeout(() => void studio.stop(), 500);

    await expect(settled).rejects.toThrow(
      new Error("the line did not settle: floor studio closed the socket"),
    );
  });

  it("fails when the test run has not started within 1 ms", async () => {
    await expect(
      runExample({ pack: packWith((line) => line), timeoutMs: 1 }),
    ).rejects.toThrow(
      new Error("the line did not settle: the test run did not start"),
    );
  });

  it("fails with the studio's refusal for a line the pack does not have", async () => {
    await expect(
      runExample({ pack: packWith((line) => line), line: "deploy" }),
    ).rejects.toThrow(
      new Error("floor studio refused: the collection has no line deploy"),
    );
  });

  it("fails to start the studio on a folder that does not exist", async () => {
    await expect(startStudio("/nonexistent/pack")).rejects.toThrow(
      new Error("floor-studio: /nonexistent/pack is not a directory"),
    );
  });
});
