import { describe, it, expect } from "vitest";
import { inOneTraceCall, sharedInTraceCall } from "./trace-call.js";

describe("inOneTraceCall", () => {
  it("shares one gate key's value across the reads one trace call starts, and makes a fresh one outside it and in another call", async () => {
    const make = () => ({});
    const [first, second] = await inOneTraceCall(() =>
      Promise.all([
        Promise.resolve().then(() => sharedInTraceCall("gate", make)),
        Promise.resolve().then(() => sharedInTraceCall("gate", make)),
      ]),
    );
    const other = await inOneTraceCall(async () =>
      sharedInTraceCall("gate", make),
    );

    expect({
      sameInCall: first === second,
      sameOutside: sharedInTraceCall("gate", make) === first,
      sameInOtherCall: other === first,
    }).toEqual({
      sameInCall: true,
      sameOutside: false,
      sameInOtherCall: false,
    });
  });
});
