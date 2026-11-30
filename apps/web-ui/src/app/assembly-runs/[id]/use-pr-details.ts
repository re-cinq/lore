import { useEffect, useState } from "react";
import type { PRDetails } from "@/lib/github";

/** Fetches the live PR details for a task on mount; null until loaded or when there is nothing to fetch. */
export function usePrDetails(taskId: string | null) {
  const [details, setDetails] = useState<PRDetails | null>(null);

  useEffect(() => {
    if (!taskId) {
      return;
    }

    fetch(`/api/tasks/${taskId}/pr-status`, {
      signal: AbortSignal.timeout(15_000),
    })
      .then((r) => r.json() as Promise<Partial<PRDetails> | null>)
      .then((body) => {
        if (Array.isArray(body?.checks) && Array.isArray(body.reviews)) {
          setDetails(body as PRDetails);
        }
      })
      .catch(() => {
        /* error fallback belongs to T006 */
      });
  }, [taskId]);

  return details;
}
