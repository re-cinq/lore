import { enforceTrue } from "../../lib/enforce.js";
import type { RunResult } from "../../domain/test-report.js";
import { executionRefusal } from "../../outbound/project/lib/trust.js";
import { ExecTestRunner } from "../../outbound/project/test-runner/test-runner-exec.js";

/** Re-verify one drifted test via a single `tests.run` for `selector` in a trusted sandbox. */
export async function reverifyDriftedTest(
  cwd: string,
  selector: string,
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  const refusal = executionRefusal(options.env ?? process.env);

  if (refusal) {
    throw new Error(refusal);
  }

  enforceSafeSelector(selector);

  return new ExecTestRunner().runTest(cwd, selector);
}

const SHELL_METACHARACTERS = /[$`"'\\;|&<>(){}\r\n\0]/;

function enforceSafeSelector(selector: string): void {
  enforceTrue(
    selector.trim() !== "",
    Error,
    "reverifyDriftedTest requires a non-blank test selector",
  );

  enforceTrue(
    !SHELL_METACHARACTERS.test(selector),
    Error,
    "reverifyDriftedTest refuses a test selector containing shell metacharacters",
  );
}
