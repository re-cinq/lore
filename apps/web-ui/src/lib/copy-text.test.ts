// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { copyText } from "./copy-text";

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
    writable: true,
  });
}

describe("copyText", () => {
  it("answers true after writing hello to the clipboard", async () => {
    const written: string[] = [];

    stubClipboard(async (text) => {
      written.push(text);
    });

    const copied = await copyText("hello");

    expect({ copied, written }).toEqual({ copied: true, written: ["hello"] });
  });

  it("answers false when the clipboard refuses the write", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));

    expect(await copyText("hello")).toBe(false);
  });
});
