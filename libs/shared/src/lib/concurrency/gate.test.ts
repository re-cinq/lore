import { describe, it, expect } from "vitest";
import { createGate } from "./gate.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("createGate", () => {
  it("runs at most 2 of 9 nested tasks at once and answers each in order", async () => {
    const gate = createGate(2);
    let running = 0;
    let most = 0;
    const task = (value: number) =>
      gate(async () => {
        running += 1;
        most = Math.max(most, running);
        await tick();
        running -= 1;

        return value;
      });
    const nested = [0, 1, 2].map((group) =>
      Promise.all([0, 1, 2].map((one) => task(group * 3 + one))),
    );

    expect({ answers: (await Promise.all(nested)).flat(), most }).toEqual({
      answers: [0, 1, 2, 3, 4, 5, 6, 7, 8],
      most: 2,
    });
  });

  it("lets the next task run after one fails", async () => {
    const gate = createGate(1);
    const failed = gate(() => Promise.reject(new Error("utopia failed")));

    await expect(failed).rejects.toThrow("utopia failed");
    expect(await gate(async () => "next")).toBe("next");
  });

  it("runs one task at a time with limit 1 when a call arrives in the turn that releases the slot to the waiting task", async () => {
    const gate = createGate(1);
    const flight = { now: 0, most: 0, order: [] as string[] };
    const tracked = (name: string) =>
      gate(async () => {
        flight.now += 1;
        flight.most = Math.max(flight.most, flight.now);
        flight.order.push(name);
        await tick();
        flight.now -= 1;
      });
    let open = () => {};
    const hold = new Promise<void>((resolve) => (open = resolve));
    const first = gate(() => hold);
    const waiting = tracked("b");

    await tick();
    const arriving = hold.then(() => tracked("c"));

    open();
    await Promise.all([first, waiting, arriving]);
    expect({ order: flight.order, most: flight.most }).toEqual({
      order: ["b", "c"],
      most: 1,
    });
  });
});
