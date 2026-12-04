// How the fake Lore refuses a request: a status and lore-api's `{ error }` word for it.

export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The factory `enforceTrue` takes for a refusal with one status. */
export function refuse(status: number): (message: string) => Refusal {
  return (message) => new Refusal(status, message);
}
