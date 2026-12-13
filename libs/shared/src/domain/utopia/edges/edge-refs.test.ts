import { describe, it, expect } from "vitest";
import {
  boundedRef,
  isSendableRef,
  REF_BYTES,
  testIdentity,
  testRefOf,
} from "./edge-refs.js";

const long = (tail: string) =>
  `re-cinq/lore:src/ab.test.ts::${"é".repeat(300)}${tail}`;

describe("a reference on an end of an edge", () => {
  it("keeps a name within 512 bytes whole and shortens a longer one to its first bytes and a hash, alike each time and apart for two long names", () => {
    const short = "re-cinq/lore:src/a.test.ts::counts rounds";
    const [one, again, other] = [long("a"), long("a"), long("b")].map(
      boundedRef,
    );

    expect({
      short: boundedRef(short),
      bytes: Buffer.byteLength(one),
      form: /^re-cinq\/lore:src\/ab\.test\.ts::é+%~[0-9a-f]{64}$/.test(one),
      alike: one === again,
      apart: one !== other,
    }).toEqual({
      short,
      bytes: REF_BYTES - 1,
      form: true,
      alike: true,
      apart: true,
    });
  });

  it("gives a name over 512 bytes one reference however its letters are cased, as names are compared without case", () => {
    const spelled = `Re-Cinq/Lore:src/Ab.test.ts::${"Counts Rounds ".repeat(40)}`;

    expect({
      alike: boundedRef(spelled) === boundedRef(spelled.toLowerCase()),
      short: Buffer.byteLength(boundedRef(spelled)),
    }).toEqual({ alike: true, short: REF_BYTES });
  });

  it("gives a test one reference however its title's whitespace and letters are written, as a runner keeps a title and a markdown link collapses it", () => {
    const reported = "Re-Cinq/Lore:src/a.test.ts::keeps  both\tValues ";
    const linked = "re-cinq/lore:src/a.test.ts::keeps both values";

    expect([
      testRefOf(reported),
      testRefOf(linked),
      testIdentity(linked),
    ]).toEqual([linked, linked, linked]);
  });

  it("takes as sendable only a text that is not empty, holds no NUL and is at most 512 bytes", () => {
    expect(
      ["a", "", "a\0b", "x".repeat(512), "x".repeat(513), "é".repeat(257)].map(
        isSendableRef,
      ),
    ).toEqual([true, false, false, true, false, false]);
  });
});
