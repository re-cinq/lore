"use client";

import { useState } from "react";
import PendingActionButton from "@/components/PendingActionButton";

interface MarkOnboardedButtonProps {
  /** Answers null once the repository is marked, or the sentence that refused it. */
  mark: () => Promise<string | null>;
}

/** Marks a repository set up by hand as onboarded, so its loops may start work. */
export default function MarkOnboardedButton({
  mark,
}: MarkOnboardedButtonProps) {
  const { marked, refusal, markOnboarded } = useMarkOutcome(mark);

  return (
    <div>
      <PendingActionButton
        action={markOnboarded}
        text="This repository is onboarded"
        pendingText="Marking it onboarded…"
        className="btn"
        disabled={marked}
      />
      {marked && (
        <p role="status">Marked onboarded: its loops may start work.</p>
      )}
      {refusal && <p role="alert">{refusal}</p>}
    </div>
  );
}

function useMarkOutcome(mark: MarkOnboardedButtonProps["mark"]) {
  const [refusal, setRefusal] = useState<string | null>(null);
  const [marked, setMarked] = useState(false);

  async function markOnboarded() {
    const said = await mark();

    setRefusal(said);
    setMarked(said === null);
  }

  return { marked, refusal, markOnboarded };
}
