"use client";

import { FormError } from "@/components/FormError";
import PendingActionButton from "@/components/PendingActionButton";
import { useRefreshingAction } from "@/components/useRefreshingAction";
import type { PlanActions } from "./plan-actions";

interface RefineAllButtonProps extends Pick<PlanActions, "refineAll"> {
  /** How many sections hold settled input no refine has used. */
  count: number;
  /** Why refining must wait, e.g. the planning agent is already working. */
  waitingOn?: string;
}

/** Sends every section with settled input to the planning agent in one run; nothing to confirm, since the agent only proposes. */
export default function RefineAllButton(props: RefineAllButtonProps) {
  const { count, refineAll, waitingOn } = props;
  const { error, pending, run } = useRefreshingAction(refineAll);

  return (
    <>
      <PendingActionButton
        action={run}
        text={`Refine all (${count})`}
        pendingText="Refining…"
        pending={pending}
        disabled={count === 0 || !!waitingOn}
        title={waitingOn}
        className="btn-secondary"
      />
      <FormError message={error} />
    </>
  );
}
