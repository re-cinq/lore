import type { components } from "@/lib/api/schema";
import TestCommandsSetup from "./specs/TestCommandsSetup";

export type OnboardingValidation = NonNullable<
  components["schemas"]["RepoStatus"]["onboarding_validation"]
>;

const CHECKS: [keyof Omit<OnboardingValidation, "at">, string][] = [
  ["webhook", "Webhook"],
  ["roundTrip", "GitHub reaches Lore"],
  ["ingestion", "First ingest stored"],
];

/** What the check after the onboarding pull request merged found: each check's state and why. */
export default function OnboardingChecks({
  validation,
}: {
  validation: OnboardingValidation;
}) {
  return (
    <>
      <ul aria-label="Onboarding checks">
        {CHECKS.map(([key, name]) => (
          <li key={key} data-status={validation[key].status}>
            {name}: {validation[key].status}. {validation[key].detail}
          </li>
        ))}
      </ul>
      <TestCommandsSetup />
    </>
  );
}
