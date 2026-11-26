// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import PairPage from "./page";

const ORIGINAL_ENV = { ...process.env };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV, LORE_API_URL: "http://api:3000" };
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

const renderFor = async (code: string | undefined) => {
  render(await PairPage({ searchParams: Promise.resolve({ code }) }));
};

describe("/auth/pair refuses to offer a confirmation it cannot back", () => {
  it.each([401, 404, 500])(
    "offers no confirm button when lore-api answers the lookup with %i",
    async (status) => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ error: "refused" }), { status }),
      );

      await renderFor("ABCD2345");

      expect({
        confirmButton: screen.queryByRole("button", { name: /confirm/i }),
        unknown: screen.queryByText(/unknown or has expired/i) !== null,
      }).toEqual({ confirmButton: null, unknown: true });
    },
  );

  it("asks lore-api nothing and offers no confirm button when the link carries no code", async () => {
    await renderFor(undefined);

    expect({
      fetches: fetchMock.mock.calls.length,
      confirmButton: screen.queryByRole("button", { name: /confirm/i }),
    }).toEqual({ fetches: 0, confirmButton: null });
  });
});
