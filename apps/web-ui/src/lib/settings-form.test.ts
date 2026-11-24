import { describe, it, expect } from "vitest";
import { parseSettingsForm, settingsFormError } from "./settings-form";

function form(fields: Record<string, string | string[]>): FormData {
  const fd = new FormData();

  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) {
      v.forEach((value) => fd.append(k, value));
      continue;
    }
    fd.set(k, v);
  }

  return fd;
}

describe("parseSettingsForm", () => {
  it("dispatch_default_type trimmed when present, omitted when blank", () => {
    expect(
      parseSettingsForm(form({ dispatch_default_type: " implementation " }))
        .dispatch_default_type,
    ).toBe("implementation");
    expect(
      "dispatch_default_type" in
        parseSettingsForm(form({ dispatch_default_type: "  " })),
    ).toBe(false);
  });

  it("task_types split into trimmed, non-empty values", () => {
    expect(
      parseSettingsForm(form({ task_types: "general, gap-fill , ,review" }))
        .task_types,
    ).toEqual(["general", "gap-fill", "review"]);
  });

  it("cross_repo enabled with the selected repos when any are chosen", () => {
    expect(
      parseSettingsForm(form({ cross_repo_repos: ["re-cinq/a", "re-cinq/b"] })),
    ).toMatchObject({
      cross_repo: true,
      cross_repo_repos: ["re-cinq/a", "re-cinq/b"],
    });
  });

  it("cross_repo disabled with empty repos when none chosen", () => {
    expect(parseSettingsForm(form({}))).toMatchObject({
      cross_repo: false,
      cross_repo_repos: [],
    });
  });

  it("trust set with auto_promote_threshold when trust_level present", () => {
    expect(parseSettingsForm(form({ trust_level: "full" })).trust).toEqual({
      level: "full",
      auto_promote_threshold: 3,
    });
  });

  it("trust key absent when trust_level missing", () => {
    expect(parseSettingsForm(form({})).trust).toBeUndefined();
  });

  it("slack_channel_id and dispatch_label trimmed when present", () => {
    expect(
      parseSettingsForm(
        form({ slack_channel_id: " C123 ", dispatch_label: " lore " }),
      ),
    ).toMatchObject({ slack_channel_id: "C123", dispatch_label: "lore" });
  });

  it("omits slack_channel_id and dispatch_label keys when blank", () => {
    const result = parseSettingsForm(
      form({ slack_channel_id: "   ", dispatch_label: "" }),
    );

    expect("slack_channel_id" in result).toBe(false);
    expect("dispatch_label" in result).toBe(false);
  });

  it("sends auto_merge.min_age_hours 6 for a field of 6, and no auto_merge for a blank, negative or fractional one", () => {
    const parsed = ["6", "", "-1", "1.5"].map(
      (hours) =>
        parseSettingsForm(form({ auto_merge_min_age_hours: hours })).auto_merge,
    );

    expect(parsed).toEqual([
      { min_age_hours: 6 },
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("sends implementation_loop.done_check true for a ticked box and false for an unticked one, and never the loop's own enabled", () => {
    const forms: Record<string, string>[] = [
      { implementation_loop_done_check: "on" },
      {},
    ];
    const parsed = forms.map(
      (fields) => parseSettingsForm(form(fields)).implementation_loop,
    );

    expect(parsed).toEqual([{ done_check: true }, { done_check: false }]);
  });

  it("sets base_image when chosen, clears it to null when blank, and omits it when the field is absent", () => {
    expect(
      parseSettingsForm(form({ base_image: "node:20-alpine" })).base_image,
    ).toBe("node:20-alpine");
    expect(parseSettingsForm(form({ base_image: "" })).base_image).toBeNull();
    expect("base_image" in parseSettingsForm(form({}))).toBe(false);
  });
});

describe("parseSettingsForm public mirror and release", () => {
  it("sends public_mirror acme/public and the release block when both changed", () => {
    expect(
      parseSettingsForm(
        form({
          public_mirror: "acme/public",
          release_enabled: "on",
          release_days: ["1", "4"],
          release_time: "09:30",
          release_timezone: "Europe/Bucharest",
        }),
        { public_mirror: null },
      ),
    ).toMatchObject({
      public_mirror: "acme/public",
      release: {
        enabled: true,
        days: [1, 4],
        time: "09:30",
        timezone: "Europe/Bucharest",
      },
    });
  });

  it("sends public_mirror null when the saved acme/public was emptied", () => {
    expect(
      parseSettingsForm(form({ public_mirror: "" }), {
        public_mirror: "acme/public",
      }),
    ).toMatchObject({ public_mirror: null });
  });

  it("sends neither key when nothing changed", () => {
    const sent = parseSettingsForm(form({ public_mirror: "acme/public" }), {
      public_mirror: "acme/public",
    });

    expect(
      Object.keys(sent).filter((key) => /mirror|release/.test(key)),
    ).toEqual([]);
  });
});

describe("parseSettingsForm implementation_loop.max_parallel", () => {
  it("sends max_parallel 3 beside done_check when the field holds 3", () => {
    expect(
      parseSettingsForm(form({ implementation_loop_max_parallel: "3" }))
        .implementation_loop,
    ).toEqual({ done_check: false, max_parallel: 3 });
  });

  it("sends no max_parallel when the field is blank, so the stored one stays", () => {
    expect(
      parseSettingsForm(form({ implementation_loop_max_parallel: " " }))
        .implementation_loop,
    ).toEqual({ done_check: false });
  });

  it("sends 6 as typed, for lore-api to refuse", () => {
    expect(
      parseSettingsForm(form({ implementation_loop_max_parallel: "6" }))
        .implementation_loop,
    ).toEqual({ done_check: false, max_parallel: 6 });
  });
});

describe("parseSettingsForm implementation_loop.max_open_prs", () => {
  it("sends max_open_prs 4 when the field holds 4", () => {
    expect(
      parseSettingsForm(form({ implementation_loop_max_open_prs: "4" }))
        .implementation_loop,
    ).toEqual({ done_check: false, max_open_prs: 4 });
  });

  it("sends max_open_prs null, no limit, when the field is blank", () => {
    expect(
      parseSettingsForm(form({ implementation_loop_max_open_prs: " " }))
        .implementation_loop,
    ).toEqual({ done_check: false, max_open_prs: null });
  });

  it("sends no max_open_prs from a form without the field", () => {
    expect(parseSettingsForm(form({})).implementation_loop).toEqual({
      done_check: false,
    });
  });

  it("sends no max_open_prs, and keeps the stored limit, when the field holds abc or 2.5", () => {
    expect(
      ["abc", "2.5"].map(
        (typed) =>
          parseSettingsForm(form({ implementation_loop_max_open_prs: typed }))
            .implementation_loop,
      ),
    ).toEqual([{ done_check: false }, { done_check: false }]);
  });
});

describe("settingsFormError", () => {
  it("refuses abc and 2.5 in the open pull request cap and accepts 4, blank and a form without the field", () => {
    const refused = (fields: Record<string, string>) =>
      settingsFormError(form(fields)) !== null;

    expect([
      refused({ implementation_loop_max_open_prs: "abc" }),
      refused({ implementation_loop_max_open_prs: "2.5" }),
      refused({ implementation_loop_max_open_prs: "4" }),
      refused({ implementation_loop_max_open_prs: " " }),
      refused({}),
    ]).toEqual([true, true, false, false, false]);
  });
});
