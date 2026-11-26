// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redirect = vi.fn();

vi.mock("next/navigation", () => ({ redirect }));

const { confirmPairing } = await import("./confirm-action");
const { sessionToken } = await import("@/lib/session-token");

let fetchMock: ReturnType<typeof vi.fn>;

const codeForm = (code: string) => {
  const form = new FormData();

  form.set("code", code);

  return form;
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.LORE_API_URL = "http://api:3000";
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("confirmPairing server action", () => {
  it("sends nothing to lore-api and reports the pairing unconfirmed when the person has no session", async () => {
    vi.mocked(sessionToken).mockResolvedValueOnce(null);
    await confirmPairing(codeForm("ABCD2345"));

    expect({
      fetches: fetchMock.mock.calls.length,
      redirectedTo: redirect.mock.calls[0]?.[0],
    }).toEqual({
      fetches: 0,
      redirectedTo: "/auth/pair?code=ABCD2345&done=0",
    });
  });

  it("reports the pairing unconfirmed, never confirmed, when lore-api refuses the confirmation", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "unknown or expired code" }), {
        status: 404,
      }),
    );

    await confirmPairing(codeForm("ABCD2345"));

    expect({
      fetches: fetchMock.mock.calls.length,
      redirectedTo: redirect.mock.calls[0]?.[0],
    }).toEqual({
      fetches: 1,
      redirectedTo: "/auth/pair?code=ABCD2345&done=0",
    });
  });

  it("sends nothing to lore-api and reports the pairing unconfirmed when the form carries no code", async () => {
    await confirmPairing(new FormData());

    expect({
      fetches: fetchMock.mock.calls.length,
      redirectedTo: redirect.mock.calls[0]?.[0],
    }).toEqual({ fetches: 0, redirectedTo: "/auth/pair?code=&done=0" });
  });
});
