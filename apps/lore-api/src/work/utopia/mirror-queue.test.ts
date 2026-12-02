import { describe, expect, it, vi } from "vitest";
import { queueMirror, queuedMirrorsDone } from "./mirror-queue.js";

describe("queueMirror", () => {
  it("runs re-cinq/lore's next mirror and logs the reason after a queued mirror threw", async () => {
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const ran: string[] = [];

    queueMirror("re-cinq/lore", () =>
      Promise.reject(new Error("tombstone failed")),
    );
    queueMirror("re-cinq/lore", async () => {
      ran.push("second");
    });
    await queuedMirrorsDone("re-cinq/lore");

    expect({ ran, logged: logged.mock.calls.map(([line]) => line) }).toEqual({
      ran: ["second"],
      logged: ["[utopia-mirror] re-cinq/lore queued mirror: tombstone failed"],
    });
    logged.mockRestore();
  });

  it("lets the request for re-cinq/lore's third mirror wait until the first has run, and answers the second at once", async () => {
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const answered: string[] = [];

    void queueMirror("re-cinq/lore", () => held).then(() =>
      answered.push("first"),
    );
    void queueMirror("re-cinq/lore", async () => undefined).then(() =>
      answered.push("second"),
    );
    void queueMirror("re-cinq/lore", async () => undefined).then(() =>
      answered.push("third"),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const beforeLetGo = [...answered];

    letGo();
    await queuedMirrorsDone("re-cinq/lore");

    expect({ beforeLetGo, after: answered }).toEqual({
      beforeLetGo: ["first", "second"],
      after: ["first", "second", "third"],
    });
  });

  it("runs the mirror queued for Re-Cinq/Lore only after the one queued for re-cinq/lore", async () => {
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const order: string[] = [];

    void queueMirror("re-cinq/lore", async () => {
      await held;
      order.push("first");
    });
    void queueMirror("Re-Cinq/Lore", async () => {
      order.push("second");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const beforeLetGo = [...order];

    letGo();
    await queuedMirrorsDone("RE-CINQ/LORE");

    expect({ beforeLetGo, after: order }).toEqual({
      beforeLetGo: [],
      after: ["first", "second"],
    });
  });
});
