"use client";

// "Start": starts one of the repository's own lines for the repository and opens the run the floor started. `*Button.tsx` keeps this exempt from no-io-in-view.
import { useState } from "react";
import { useRouter } from "next/navigation";
import PendingActionButton from "@/components/PendingActionButton";
import type { components } from "@/lib/api/schema";
import { liveFetch } from "@/lib/live-fetch";

type StartAnswer = Partial<components["schemas"]["RepoLineStarted"]> & {
  error?: string;
};

interface StartLineButtonProps {
  /** `owner/name` */
  repo: string;
  line: string;
}

export default function StartLineButton(props: StartLineButtonProps) {
  const { error, start } = useStart(props);

  return (
    <span>
      {error ? <span className="meta">{error}</span> : null}
      <PendingActionButton
        action={start}
        text="Start"
        pendingText="Starting…"
        className="btn"
      />
    </span>
  );
}

/** The ask and the navigation it ends in: the run is a page of its own, and a refusal stays beside the button. */
function useStart({ repo, line }: StartLineButtonProps) {
  const router = useRouter();
  const [error, setError] = useState<string>();

  async function start(): Promise<void> {
    const answer = await askToStart(repo, line);

    setError(answer.error);

    if (answer.run_id) {
      router.push(`/assembly-runs/${encodeURIComponent(answer.run_id)}`);
    }
  }

  return { error, start };
}

async function askToStart(repo: string, line: string): Promise<StartAnswer> {
  const res = await liveFetch(
    `/api/repos/${repo}/lines/${encodeURIComponent(line)}/start`,
    { method: "POST" },
  );
  const answer = (await res.json()) as StartAnswer;

  return res.ok
    ? answer
    : { error: answer.error ?? `start failed (${res.status})` };
}
