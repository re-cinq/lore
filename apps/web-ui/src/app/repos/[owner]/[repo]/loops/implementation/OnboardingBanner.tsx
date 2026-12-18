import type { ReactNode } from "react";
import Link from "next/link";
import { Alert } from "@/components/Alert";
import PendingActionButton from "@/components/PendingActionButton";
import type { ImplementationLoop } from "@/lib/api/backlog";

interface OnboardingBannerProps {
  loop: ImplementationLoop;
  retry: () => Promise<void>;
}

/** Why an enabled loop picks nothing. The loop only works repos whose onboarding PR has merged, and before this banner the page showed such a repo as enabled with its tickets queued. */
export default function OnboardingBanner({
  loop,
  retry,
}: OnboardingBannerProps) {
  if (!loop.enabled || loop.onboarding.merged) {
    return null;
  }

  const { note, action } = onboardingStep(loop.onboarding, retry);

  return (
    <Alert action={action}>
      The loop is on but won&apos;t pick tickets: Lore only works repos whose
      onboarding PR has merged. {note}
    </Alert>
  );
}

interface OnboardingStep {
  note?: string;
  action: ReactNode;
}

/** The one action that moves onboarding forward: merge the PR it already opened, follow the run already under way, or queue it. Retrying while a PR waits or a run is in flight would only be refused by the onboard guard. */
function onboardingStep(
  onboarding: ImplementationLoop["onboarding"],
  retry: () => Promise<void>,
): OnboardingStep {
  const task = onboarding.last_task;

  if (onboarding.pr_url) {
    return mergeStep(onboarding.pr_url);
  }

  if (task?.in_flight) {
    return runningStep(task.id);
  }

  if (task) {
    return failedStep(task.failure_reason, retry);
  }

  return freshStep(retry);
}

function mergeStep(prUrl: string): OnboardingStep {
  return {
    action: (
      <a href={prUrl} className="btn">
        Merge the onboarding PR
      </a>
    ),
  };
}

function runningStep(taskId: string): OnboardingStep {
  return {
    action: (
      <Link href={`/assembly-runs/${taskId}`} className="btn btn-secondary">
        Onboarding is running
      </Link>
    ),
  };
}

function failedStep(
  failureReason: string | null | undefined,
  retry: () => Promise<void>,
): OnboardingStep {
  return {
    note: `Onboarding failed: ${failureReason ?? "no reason was recorded."}`,
    action: <OnboardButton label="Retry onboarding" retry={retry} />,
  };
}

function freshStep(retry: () => Promise<void>): OnboardingStep {
  return {
    note: "This repo has not been onboarded yet.",
    action: <OnboardButton label="Onboard this repo" retry={retry} />,
  };
}

interface OnboardButtonProps {
  label: string;
  retry: () => Promise<void>;
}

/** Queues onboarding. Disabled until the retry server action resolves, so a double click cannot queue two. */
function OnboardButton({ label, retry }: OnboardButtonProps) {
  return (
    <PendingActionButton
      action={retry}
      text={label}
      pendingText="Queuing…"
      className="btn"
    />
  );
}
