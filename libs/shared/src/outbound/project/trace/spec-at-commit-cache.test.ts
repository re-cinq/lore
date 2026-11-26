import { describe, it, expect } from "vitest";
import { SpecAtCommitCache } from "./spec-at-commit-cache.js";

const FULL = "a".repeat(40);

const pending = () => {
  let resolve: (text: string | null) => void = () => undefined;
  let reject: (failure: Error) => void = () => undefined;
  const promise = new Promise<string | null>((done, failed) => {
    resolve = done;
    reject = failed;
  });

  return { promise, resolve, reject };
};

const settled = () => new Promise((resolve) => setImmediate(resolve));

const counting = () => {
  const asked: string[] = [];

  return {
    asked,
    read: (text: string | null) => async () => {
      asked.push(text ?? "none");

      return text;
    },
  };
};

describe("SpecAtCommitCache", () => {
  it("reads specs/a/spec.md once at a full commit SHA however often it is asked, and every time at the short SHA aaaaaaa", async () => {
    const cache = new SpecAtCommitCache();
    const { asked, read } = counting();
    const at = (commit: string) => ({
      repo: "o/r",
      path: "specs/a/spec.md",
      commit,
    });

    await cache.read(at(FULL), read("# A"));
    await cache.read({ ...at(FULL), repo: "O/R" }, read("# A"));
    await cache.read(at("aaaaaaa"), read("# A"));
    await cache.read(at("aaaaaaa"), read("# A"));

    expect(asked).toEqual(["# A", "# A", "# A"]);
  });

  it("keeps no failed read, so the next ask at the same commit reads again", async () => {
    const cache = new SpecAtCommitCache();
    const at = { repo: "o/r", path: "specs/a/spec.md", commit: FULL };
    const first = cache.read(at, async () => {
      throw new Error("GitHub answered 503");
    });

    await expect(first).rejects.toThrow("GitHub answered 503");
    expect(await cache.read(at, async () => "# A")).toBe("# A");
  });

  it("drops the oldest spec once the text it holds passes 10 characters, and keeps the newest", async () => {
    const cache = new SpecAtCommitCache({ chars: 10, entries: 100 });
    const { asked, read } = counting();
    const at = (path: string) => ({ repo: "o/r", path, commit: FULL });

    await cache.read(at("a.md"), read("aaaaaa"));
    await cache.read(at("b.md"), read("bbbbbb"));
    await cache.read(at("a.md"), read("aaaaaa"));
    await cache.read(at("a.md"), read("aaaaaa"));

    expect(asked).toEqual(["aaaaaa", "bbbbbb", "aaaaaa"]);
  });

  it("keeps no read that found no file, so specs/a/spec.md is read again at the same commit once the installation can see it", async () => {
    const cache = new SpecAtCommitCache();
    const { asked, read } = counting();
    const at = { repo: "o/r", path: "specs/a/spec.md", commit: FULL };

    await cache.read(at, read(null));
    await cache.read(at, read("# A"));
    await cache.read(at, read("# A"));

    expect(asked).toEqual(["none", "# A"]);
  });

  it("counts no text of a.md, whose read was evicted while in flight, so c.md is still kept after it", async () => {
    const cache = new SpecAtCommitCache({ chars: 10, entries: 1 });
    const { asked, read } = counting();
    const at = (path: string) => ({ repo: "o/r", path, commit: FULL });
    const slow = pending();

    void cache.read(at("a.md"), () => slow.promise);
    await cache.read(at("b.md"), read("bbbbbb"));
    slow.resolve("aaaaaa");
    await settled();
    await cache.read(at("c.md"), read("cccccc"));
    await cache.read(at("c.md"), read("cccccc"));

    expect(asked).toEqual(["bbbbbb", "cccccc"]);
  });

  it("keeps the newer read of a.md when the evicted older read of a.md fails after it", async () => {
    const cache = new SpecAtCommitCache({ chars: 100, entries: 1 });
    const { asked, read } = counting();
    const at = (path: string) => ({ repo: "o/r", path, commit: FULL });
    const slow = pending();
    const older = cache.read(at("a.md"), () => slow.promise);

    older.catch(() => undefined);
    await cache.read(at("b.md"), read("bbb"));
    await cache.read(at("a.md"), read("aaa"));
    slow.reject(new Error("GitHub answered 503"));
    await settled();
    await cache.read(at("a.md"), read("aaa"));

    expect(asked).toEqual(["bbb", "aaa"]);
  });
});
