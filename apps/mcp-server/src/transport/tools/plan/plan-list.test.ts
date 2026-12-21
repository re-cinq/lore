import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toolHandlers } from "../shared/tool-test-helpers.js";
import { registerPlanListTool } from "./plan-list.js";

const fetchMock = vi.fn();
const planList = toolHandlers(registerPlanListTool, "agent")["lore_plan_list"];
const API = "https://lore-api.example.com";
const PLAN = {
  id: "b4b2026f-1111-2222-3333-444455556666",
  title: "Faster checkout",
  type: "feature",
  status: "draft",
  version: 3,
  createdBy: "ana",
  updatedAt: "2026-12-21T09:00:00.000Z",
};
const OTHER = {
  ...PLAN,
  id: "c5c3137a-1111-2222-3333-444455556666",
  title: "Split the tax call",
  type: "refactor",
  status: "approved",
  createdBy: "ben",
  updatedAt: "2026-12-20T09:00:00.000Z",
};
const ONBOARDED = {
  ok: true,
  json: async () => ({ repos: [{ full_name: "acme/shop" }], total: 1 }),
};
const REFUSED = {
  ok: false,
  status: 403,
  text: async () => "repository not allowed",
  json: async () => ({}),
};

describe("lore_plan_list", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("LORE_API_URL", API);
    vi.stubEnv("LORE_INGEST_TOKEN", "tok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("lists the repository's plans under the name Lore holds, whatever case the caller wrote, one line each with the id the other plan tools take, and writes nothing", async () => {
    answeringPlans([PLAN, OTHER]);

    const result = await planList({ repo: "Acme/SHOP" });

    expect({
      asked: fetchMock.mock.calls.map(([url]) => url),
      writes: fetchMock.mock.calls.filter(
        ([, opts]) =>
          ((opts as { method?: string })?.method ?? "GET") !== "GET",
      ).length,
      lines: result.content[0].text.split("\n"),
    }).toEqual({
      asked: [
        expect.stringContaining(`${API}/api/repos?`),
        `${API}/api/repos/acme/shop/plans`,
      ],
      writes: 0,
      lines: [
        `${PLAN.id} [draft] feature "Faster checkout" (ana, 2026-12-21T09:00:00.000Z)`,
        `${OTHER.id} [approved] refactor "Split the tax call" (ben, 2026-12-20T09:00:00.000Z)`,
      ],
    });
  });

  it("says a repository has no plans and names the tool that starts one", async () => {
    answeringPlans([]);

    const result = await planList({ repo: "acme/shop" });

    expect(result.content[0].text).toBe(
      "acme/shop has no plans yet. lore_plan_create starts one.",
    );
  });

  it("says the plans could not be fetched, and lists none, when lore-api refuses", async () => {
    fetchMock.mockResolvedValueOnce(ONBOARDED).mockResolvedValue(REFUSED);

    const result = await planList({ repo: "acme/shop" });

    expect(result.content[0].text).toMatch(/plans|denied/i);
    expect(result.content[0].text).not.toContain("[draft]");
  });

  it("asks for no plans of a repository Lore has not onboarded, and says so", async () => {
    answeringPlans([PLAN]);

    const result = await planList({ repo: "acme/other" });

    expect({
      calls: fetchMock.mock.calls.length,
      text: result.content[0].text,
    }).toEqual({
      calls: 1,
      text: "acme/other is not onboarded into Lore, or you cannot see it. lore_list_repos lists the repositories you can plan in.",
    });
  });

  it("asks lore-api nothing without a repository on a gateway, which has no checkout to detect one from", async () => {
    await planList({});

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function answeringPlans(plans: object[]) {
  fetchMock
    .mockResolvedValueOnce(ONBOARDED)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ plans }) });
}
