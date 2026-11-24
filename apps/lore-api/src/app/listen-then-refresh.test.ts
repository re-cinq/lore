import { describe, it, expect, vi } from "vitest";
import { listenThenRefresh } from "./listen-then-refresh.js";

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => (resolve = done));

  return { promise, resolve };
}

describe("listenThenRefresh", () => {
  it("starts the refresh only once the server listens", async () => {
    const listening = deferred();
    const refresh = vi.fn(() => new Promise<void>(() => {}));
    const started = listenThenRefresh(() => listening.promise, refresh);
    const beforeListening = refresh.mock.calls.length;

    listening.resolve();
    await started;

    expect([beforeListening, refresh.mock.calls.length]).toEqual([0, 1]);
  });

  it("finishes the start while the refresh has not finished", async () => {
    const refresh = vi.fn(() => new Promise<void>(() => {}));

    await expect(
      listenThenRefresh(async () => {}, refresh),
    ).resolves.toBeUndefined();
  });
});
