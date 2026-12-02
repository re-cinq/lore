import { describe, expect, it, vi } from "vitest";
import { projectFor } from "../../outbound/project-boot.js";
import type { Pool } from "pg";
import type { LoopSwitch } from "@re-cinq/lore-shared/loops/loop-kinds.js";
import { disarmAutoMerge } from "../routes/repos/auto-merge-gate.js";
import { actingProjectFor } from "./acting-project.js";
import { reviewStartRoute } from "../routes/floor/review-start.js";
import {
  mirrorMoveRoute,
  mirrorMoveSeams,
} from "../routes/mirror/mirror-move.js";
import { productionRevalidateDeps } from "../routes/repos/revalidate-deps.js";
import {
  PERSON_GITHUB_TOKEN,
  servedAs,
  servedPersonServer,
  useServedPersonEnv,
  type Caller,
} from "./served-person.fixtures.js";

vi.mock("../../outbound/project-boot.js", () => ({ projectFor: vi.fn() }));

const REPO = "acme/app";
const APP = "the App";

const tokenOf = (env: NodeJS.ProcessEnv | undefined): string =>
  env?.GITHUB_TOKEN ?? APP;

function projectsAsked(): string[][] {
  return vi
    .mocked(projectFor)
    .mock.calls.map(([repo, env]) => [repo, tokenOf(env)]);
}

async function switchLoop(pool: Pool, repo: string, change: LoopSwitch) {
  await (await actingProjectFor(repo, pool)).loops.switch(change);

  if (change.key === "merge" && !change.enabled) {
    await disarmAutoMerge(pool, repo);
  }
}

async function askedBy(
  caller: Caller,
  work: Parameters<typeof servedAs>[1],
): Promise<string[][]> {
  vi.mocked(projectFor).mockReset();
  vi.mocked(projectFor).mockRejectedValue(new Error("no GitHub in this test"));
  await servedAs(caller, (pool) => work(pool).catch(() => undefined));

  return projectsAsked();
}

describe("handlers that change GitHub take their ports as whoever asked (FR-290)", () => {
  useServedPersonEnv();

  it("takes back armed auto-merge with the person's token when a signed-in person switches the merge loop off, and as the App for a service token", async () => {
    const off = { key: "merge", enabled: false } as const;

    expect({
      person: await askedBy("person", (pool) => switchLoop(pool, REPO, off)),
      service: await askedBy("service", (pool) => switchLoop(pool, REPO, off)),
    }).toEqual({
      person: [[REPO, PERSON_GITHUB_TOKEN]],
      service: [[REPO, APP]],
    });
  });

  it("seeds the backlog labels with the person's token when a signed-in person switches the implementation loop on, and as the App for a service token", async () => {
    const on = { key: "implementation", enabled: true } as const;

    expect({
      person: await askedBy("person", (pool) => switchLoop(pool, REPO, on)),
      service: await askedBy("service", (pool) => switchLoop(pool, REPO, on)),
    }).toEqual({
      person: [[REPO, PERSON_GITHUB_TOKEN]],
      service: [[REPO, APP]],
    });
  });

  it("starts the ingest workflows with the person's token when a signed-in person's Update setup re-runs the onboarding checks, and as the App for a service token", async () => {
    const startIngest = (
      pool: Parameters<typeof productionRevalidateDeps>[0],
    ) => productionRevalidateDeps(pool).startIngest(REPO);

    expect({
      person: await askedBy("person", startIngest),
      service: await askedBy("service", startIngest),
    }).toEqual({
      person: [[REPO, PERSON_GITHUB_TOKEN]],
      service: [[REPO, APP]],
    });
  });

  it("announces a review a signed-in person starts by hand with the person's token, and as the App for a service token", async () => {
    const asked: Record<string, string[][]> = {};

    for (const caller of ["person", "service"] as const) {
      vi.mocked(projectFor).mockReset();
      vi.mocked(projectFor).mockRejectedValue(new Error("no GitHub here"));
      await servedPersonServer([reviewStartRoute()]).post(
        caller,
        "/api/review/start",
        { repo: REPO, pr_number: 7 },
      );
      asked[caller] = projectsAsked();
    }

    expect(asked).toEqual({
      person: [[REPO, PERSON_GITHUB_TOKEN]],
      service: [[REPO, APP]],
    });
  });

  it("sets the mirror's LORE_MIRROR variable with the person's token when a signed-in person moves a mirror, and as the App for a service token", async () => {
    const writers: string[] = [];
    const { pool } = servedPersonServer([]);
    const moved = servedPersonServer([
      mirrorMoveRoute(
        () => pool,
        mirrorMoveSeams(
          () => pool,
          (env) => {
            writers.push(env === process.env ? APP : tokenOf(env));

            return {} as never;
          },
        ),
      ),
    ]);
    const move = { confirm: "acme/public" };

    await moved.post("person", `/api/repos/${REPO}/mirror/move`, move);
    await moved.post("service", `/api/repos/${REPO}/mirror/move`, move);

    expect(writers).toEqual([PERSON_GITHUB_TOKEN, APP]);
  });
});
