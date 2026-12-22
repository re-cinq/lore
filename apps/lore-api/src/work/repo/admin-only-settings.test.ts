import { describe, expect, it } from "vitest";
import { adminOnlyChanges } from "./admin-only-settings.js";

describe("adminOnlyChanges", () => {
  it("names nothing for a patch of everyday settings", () => {
    const patch = {
      auto_review: true,
      slack_channel_id: "C123",
      dispatch_label: "lore",
      digest: { enabled: true },
      implementation_loop: { enabled: true, max_parallel: 3 },
      issue_triage: { enabled: false },
      spec_upkeep: { enabled: false },
      spec_tickets: { enabled: false },
      auto_merge: { enabled: true, min_age_hours: 2 },
      cross_repo: true,
      cross_repo_repos: ["acme/other"],
      cross_repo_kbs: [],
      release: { enabled: true },
      trust: { level: "docs" },
    };

    expect(adminOnlyChanges(patch, {})).toEqual([]);
  });

  it("names every other setting the patch changes, one nobody has listed yet included", () => {
    const patch = {
      base_image: "node",
      public_mirror: "acme/public",
      utopia: { kb_id: "kb-1" },
      review_below_write: true,
      something_new: 1,
      slack_channel_id: "C123",
    };

    expect(adminOnlyChanges(patch, null)).toEqual([
      "base_image",
      "public_mirror",
      "utopia",
      "review_below_write",
      "something_new",
    ]);
  });

  it("lets the stored value be sent again, as the settings page does on every save", () => {
    const stored = { base_image: "node", utopia: { kb_id: "kb-1" } };

    expect(
      adminOnlyChanges({ ...stored, public_mirror: null }, stored),
    ).toEqual([]);
  });
});
