import { describe, it, expect } from "vitest";
import { registerPlanTools } from "./index.js";

describe("registerPlanTools", () => {
  it("registers the list and create tools, lore_plan_read before lore_plan_edit, then the steps of the planning flow", () => {
    const registered: string[] = [];

    registerPlanTools(
      {
        tool(name: string) {
          registered.push(name);
        },
      } as never,
      "agent",
    );

    expect(registered).toEqual([
      "lore_plan_list",
      "lore_plan_create",
      "lore_plan_read",
      "lore_plan_edit",
      "lore_plan_draft",
      "lore_plan_refine",
      "lore_plan_prototype",
      "lore_plan_validate",
      "lore_plan_approve",
      "lore_plan_reopen",
    ]);
  });
});
