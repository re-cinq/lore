import Link from "next/link";
import type { LoopHold } from "@/lib/api/loops";
import styles from "./LoopHeld.module.scss";

/** Why an enabled loop does nothing yet, with the way to free it: the onboarding pull request, or onboarding itself when none exists. */
export default function LoopHeld({ held }: { held: LoopHold }) {
  return (
    <div role="status" className={styles.held}>
      {held.sentence} ·{" "}
      {held.onboarding_pr_url ? (
        <OnboardingPullRequest url={held.onboarding_pr_url} />
      ) : (
        <OnboardRepository />
      )}
    </div>
  );
}

function OnboardingPullRequest({ url }: { url: string }) {
  return (
    <>
      see{" "}
      <a href={url} target="_blank" rel="noreferrer">
        the onboarding pull request
      </a>
    </>
  );
}

function OnboardRepository() {
  return <Link href="/onboard">onboard the repository</Link>;
}
