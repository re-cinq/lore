/** A shared cap on work in flight: every task passed through one gate waits while `limit` others run, however the callers nest or batch them. */
export type Gate = <T>(task: () => Promise<T>) => Promise<T>;

/** The slots of one gate: a finished task hands its slot straight to the next waiter, so a call arriving between the two finds the gate still full and queues behind them. */
class Slots {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  acquire(): Promise<void> {
    if (this.running < this.limit) {
      this.running += 1;

      return Promise.resolve();
    }

    return new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  release(): void {
    const next = this.waiting.shift();

    if (next) {
      next();

      return;
    }
    this.running -= 1;
  }
}

export function createGate(limit: number): Gate {
  const slots = new Slots(limit);

  return async (task) => {
    await slots.acquire();

    try {
      return await task();
    } finally {
      slots.release();
    }
  };
}
