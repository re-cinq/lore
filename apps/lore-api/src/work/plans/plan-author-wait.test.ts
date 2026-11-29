import { describe, expect, it } from "vitest";
import { openPlanForAuthor } from "./plan-author-wait.js";

const WAIT = {
  planId: "p1",
  parked: { lineId: "run-1", nodeId: "author", iteration: 1, visitId: "v-1" },
};

function plansOf(status: string | null) {
  const reopened: string[] = [];
  const authorWaits = openPlanForAuthor({
    planOf: async (planId) => (status ? { id: planId, status } : null),
    reopen: async (planId) => void reopened.push(planId),
  });

  return { reopened, authorWaits };
}

describe("openPlanForAuthor", () => {
  it("reopens approved plan p1 whose line waits on its author", async () => {
    const { reopened, authorWaits } = plansOf("approved");

    const answer = await authorWaits(WAIT);

    expect({ answer, reopened }).toEqual({ answer: true, reopened: ["p1"] });
  });

  it("leaves a draft plan as it is", async () => {
    const { reopened, authorWaits } = plansOf("draft");

    const answer = await authorWaits(WAIT);

    expect({ answer, reopened }).toEqual({ answer: false, reopened: [] });
  });

  it("answers false for a plan that is not held here", async () => {
    const { reopened, authorWaits } = plansOf(null);

    const answer = await authorWaits(WAIT);

    expect({ answer, reopened }).toEqual({ answer: false, reopened: [] });
  });
});
