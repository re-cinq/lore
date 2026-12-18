// A GitHub read that fails while a line start is decided is answered `503 github_unavailable`; any other throw is passed on.
import { refuse, type Refusal } from "./line-start-problem.js";

/** Raised for a GitHub read that failed, so the decision can tell it from any other throw. */
class GithubUnavailable extends Error {}

/** Marks a failure of the read as GitHub being unavailable. */
export function fromGithub<T>(reading: Promise<T>): Promise<T> {
  return reading.catch((cause: unknown) => {
    throw new GithubUnavailable("GitHub could not be read", { cause });
  });
}

export function answerGithubUnavailable(error: unknown): Promise<Refusal> {
  return error instanceof GithubUnavailable
    ? Promise.resolve(
        refuse(
          "github_unavailable",
          "GitHub could not be read to decide who starts the line.",
        ),
      )
    : Promise.reject(error);
}
