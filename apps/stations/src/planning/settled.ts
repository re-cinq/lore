import type { Report } from "@re-cinq/floor-station";

const SUCCESS: Report = { outcome: "success" };

// A post that will not go through fails the node with what lore-api said: the person's section would otherwise be left with no answer and nothing to show why.
export async function settled(post: () => Promise<void>): Promise<Report> {
  try {
    await post();

    return SUCCESS;
  } catch (err) {
    return { outcome: "failed", error: (err as Error).message };
  }
}
