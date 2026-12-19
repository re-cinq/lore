// Validate a plan before approval (specs/7-feature-planning): a person asks for the validator to read a draft plan.

import { enforceTrue } from "../../../lib/enforce.js";
import { apiError } from "../../../lib/api-error.js";

/** The refusal a validation asks before it starts. */
export function assertValidatable(plan: { status: string }): void {
  enforceTrue(
    plan.status === "draft",
    apiError(409),
    "the plan is approved; validation runs before approval",
  );
}
