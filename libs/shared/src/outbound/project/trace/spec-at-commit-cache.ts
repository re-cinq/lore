// Specs read at a full commit SHA, kept across calls of the trace port: what a commit holds never changes, so a spec read once at one is never read from GitHub again while it stays in the cache. The cache is bounded by the text it holds and by how many reads it keeps.

/** Only a full SHA names one commit for good; a short one could come to name two. */
const FULL_SHA = /^[0-9a-f]{40}$/;

export interface CacheBounds {
  /** The characters of text the cache holds at most. */
  chars: number;
  /** The reads it keeps at most, those still in flight among them. */
  entries: number;
}

export const SPEC_CACHE_BOUNDS: CacheBounds = {
  chars: 32 * 1024 * 1024,
  entries: 4096,
};

/** A read at a full SHA is shared by every caller while it is kept, the oldest dropped first once a bound is passed; a failed read and a read that found no file are never kept, and a read at any other ref is never cached. */
export class SpecAtCommitCache {
  private readonly held = new Map<string, Promise<string | null>>();
  private readonly sizes = new Map<string, number>();
  private used = 0;

  constructor(private readonly bounds: CacheBounds = SPEC_CACHE_BOUNDS) {}

  /** The spec `path` of `repo` at `commit`, kept or read with `read`. */
  read(
    { repo, path, commit }: { repo: string; path: string; commit: string },
    read: () => Promise<string | null>,
  ): Promise<string | null> {
    return FULL_SHA.test(commit)
      ? this.through(`${repo.toLowerCase()}|${commit}|${path}`, read)
      : read();
  }

  private through(key: string, read: () => Promise<string | null>) {
    const held = this.held.get(key);

    if (held) {
      return held;
    }
    const reading = read();

    this.held.set(key, reading);
    void reading.then(
      (text) => this.settled(key, reading, text),
      () => this.forget(key, reading),
    );

    return reading;
  }

  /** A read the cache still holds under its key is kept with its text, or dropped when the commit held no such file: GitHub answers 404 too while the installation cannot see the repo, which can change. A read evicted or replaced meanwhile changes nothing. */
  private settled(
    key: string,
    reading: Promise<string | null>,
    text: string | null,
  ): void {
    if (this.held.get(key) !== reading) {
      return;
    }

    if (text === null) {
      this.drop(key);

      return;
    }
    this.kept(key, text.length);
  }

  private forget(key: string, reading: Promise<string | null>): void {
    if (this.held.get(key) === reading) {
      this.drop(key);
    }
  }

  private kept(key: string, size: number): void {
    this.sizes.set(key, size);
    this.used += size;

    for (const oldest of this.held.keys()) {
      if (!this.overBounds()) {
        return;
      }
      this.drop(oldest);
    }
  }

  private overBounds(): boolean {
    return (
      this.used > this.bounds.chars || this.held.size > this.bounds.entries
    );
  }

  private drop(key: string): void {
    this.used -= this.sizes.get(key) ?? 0;
    this.sizes.delete(key);
    this.held.delete(key);
  }
}
