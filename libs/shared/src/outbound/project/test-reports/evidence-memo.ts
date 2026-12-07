/** How many branches one process keeps a read for: a completed report can be megabytes. */
export const REMEMBERED_BRANCHES = 8;

interface Remembered<T> {
  builtFrom: string;
  read: Promise<T>;
}

/** Keeps one read per branch for as long as what it was built from stays the same, so the branch's reports are loaded once and not again for every caller. Callers asking while the read is under way share it. A failed read is not kept. */
export class EvidenceMemo<T> {
  private readonly kept = new Map<string, Remembered<T>>();

  constructor(private readonly limit = REMEMBERED_BRANCHES) {}

  /** The kept read of `branch` when it was built from `builtFrom`, else a new `load`, kept in its place. */
  read(branch: string, builtFrom: string, load: () => Promise<T>): Promise<T> {
    const held = this.kept.get(branch);
    const fresh = held?.builtFrom === builtFrom ? held : undefined;
    const remembered = fresh ?? { builtFrom, read: load() };

    this.keep(branch, remembered);

    if (!fresh) {
      this.forgetWhenFailed(branch, remembered);
    }

    return remembered.read;
  }

  /** Puts the branch last, as the one used most recently, and drops the ones used longest ago over the limit. */
  private keep(branch: string, remembered: Remembered<T>): void {
    this.kept.delete(branch);
    this.kept.set(branch, remembered);

    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= this.limit) {
        break;
      }
      this.kept.delete(oldest);
    }
  }

  private forgetWhenFailed(branch: string, remembered: Remembered<T>): void {
    remembered.read.catch(() => {
      if (this.kept.get(branch) === remembered) {
        this.kept.delete(branch);
      }
    });
  }
}
