import type { components } from "@/lib/api/schema";
import { StatusPill, type StatusTone } from "@/components/StatusPill";
import styles from "./OnboardingChecks.module.scss";
import TestCommandsSetup from "./specs/TestCommandsSetup";

export type OnboardingValidation = NonNullable<
  components["schemas"]["RepoStatus"]["onboarding_validation"]
>;

const CHECKS: [keyof Omit<OnboardingValidation, "at">, string][] = [
  ["webhook", "Webhook"],
  ["roundTrip", "GitHub reaches Lore"],
  ["ingestion", "First ingest stored"],
];

const TONE: Record<OnboardingValidation["webhook"]["status"], StatusTone> = {
  passed: "ok",
  failed: "err",
  waiting: "waiting",
};

/** What the check after the onboarding pull request merged found: each check's state and why. */
export default function OnboardingChecks({
  validation,
}: {
  validation: OnboardingValidation;
}) {
  return (
    <>
      <ul aria-label="Onboarding checks" className={styles.checks}>
        {CHECKS.map(([key, name]) => (
          <Check key={key} name={name} result={validation[key]} />
        ))}
      </ul>
      <TestCommandsSetup />
    </>
  );
}

function Check({
  name,
  result,
}: {
  name: string;
  result: OnboardingValidation["webhook"];
}) {
  return (
    <li className={styles.check}>
      <StatusPill label={result.status} tone={TONE[result.status]} />
      <span className={styles.name}>{name}</span>
      <span className={styles.detail}>{result.detail}</span>
    </li>
  );
}
