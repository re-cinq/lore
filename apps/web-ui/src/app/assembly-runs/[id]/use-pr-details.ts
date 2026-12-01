import { useEffect, useState } from "react";
import type { PRDetails } from "@/lib/github";

type PrDetailsState =
  | { status: "loading" }
  | { status: "loaded"; details: PRDetails }
  | { status: "unavailable" };

type SettledPrDetails = { taskId: string; state: PrDetailsState };

/** Fetches live PR details for a task on mount; unavailable on any fetch failure. */
export function usePrDetails(taskId: string | null): PrDetailsState {
  const [settled, setSettled] = useState<SettledPrDetails | null>(null);

  useEffect(() => {
    if (!taskId) {
      return;
    }

    let cancelled = false;

    void loadPrDetails(taskId).then((state) => {
      if (!cancelled) {
        setSettled({ taskId, state });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [taskId]);

  return currentPrState(taskId, settled);
}

function currentPrState(
  taskId: string | null,
  settled: SettledPrDetails | null,
): PrDetailsState {
  return taskId && settled?.taskId === taskId
    ? settled.state
    : { status: "loading" };
}

async function loadPrDetails(taskId: string): Promise<PrDetailsState> {
  try {
    const response = await fetch(`/api/tasks/${taskId}/pr-status`, {
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      return { status: "unavailable" };
    }

    const body: unknown = await response.json();

    return parsePrDetails(body);
  } catch {
    return { status: "unavailable" };
  }
}

function parsePrDetails(body: unknown): PrDetailsState {
  if (isPrDetails(body)) {
    return { status: "loaded", details: body };
  }

  return { status: "unavailable" };
}

function isPrDetails(body: unknown): body is PRDetails {
  if (typeof body !== "object" || body === null) {
    return false;
  }

  const candidate = body as Partial<PRDetails>;

  return Array.isArray(candidate.checks) && Array.isArray(candidate.reviews);
}
