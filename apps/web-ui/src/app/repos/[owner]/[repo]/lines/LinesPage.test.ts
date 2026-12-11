// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

const { default: LinesPage } = await import("./LinesPage");
const { sessionToken } = await import("@/lib/session-token");

const LINE = {
  name: "triage-experiment",
  floor_id: "acme-widgets-triage-experiment",
};

beforeEach(() => {
  process.env.LORE_API_URL = "http://api:3000";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const params = Promise.resolve({ owner: "acme", repo: "widgets" });

describe("LinesPage", () => {
  it("hands the list view the lines lore-api lists for acme/widgets", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ lines: [LINE] }))),
    );

    expect((await LinesPage({ params })).props).toEqual({
      repo: "acme/widgets",
      lines: [LINE],
    });
  });

  it("shows the failure instead of an empty list when lore-api errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "db unavailable" }), {
            status: 503,
          }),
      ),
    );

    expect((await LinesPage({ params })).props).toEqual({
      message: "Couldn't load lines: db unavailable",
    });
  });

  it("shows an unconfigured message rather than an empty list when there is no session to call lore-api with", async () => {
    vi.mocked(sessionToken).mockResolvedValueOnce(null);

    expect((await LinesPage({ params })).props).toEqual({
      message: "Lines are unavailable: lore-api isn't configured.",
    });
  });
});
