// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import type { ImplementationLoop } from "@/lib/api/backlog";
import OnboardingBanner from "./OnboardingBanner";

function renderView(over: Partial<ImplementationLoop>) {
  const retryOnboarding = vi.fn(async () => {});
  const loop: ImplementationLoop = {
    enabled: false,
    onboarding: { merged: true, pr_url: null, last_task: null },
    current: [],
    current_run_id: null,
    current_run_ids: [],
    next: [],
    parked: [],
    recent: [],
    awaiting_merge: [],
    ...over,
  };
  const rendered = render(
    <OnboardingBanner loop={loop} retry={retryOnboarding} />,
  );

  return { ...rendered, retryOnboarding };
}

describe("OnboardingBanner when the repo is not onboarded", () => {
  it("says the loop picks nothing, shows why onboarding failed, and offers to retry it", () => {
    const { getByText, getByRole, retryOnboarding } = renderView({
      enabled: true,
      onboarding: {
        merged: false,
        pr_url: null,
        last_task: {
          id: "d5602eb8",
          status: "failed",
          failure_reason: "Git Repository is empty.",
          in_flight: false,
        },
      },
    });

    expect(getByText(/won't pick tickets/)).toBeTruthy();
    expect(getByText(/Git Repository is empty\./)).toBeTruthy();
    fireEvent.click(getByRole("button", { name: "Retry onboarding" }));
    expect(retryOnboarding).toHaveBeenCalledTimes(1);
  });

  it("links to the open onboarding PR instead of offering a retry while one waits to merge", () => {
    const { getByRole, queryByRole } = renderView({
      enabled: true,
      onboarding: {
        merged: false,
        pr_url: "https://github.com/re-cinq/Otto/pull/216",
        last_task: {
          id: "t2",
          status: "pr-created",
          failure_reason: null,
          in_flight: true,
        },
      },
    });

    expect(
      getByRole("link", { name: "Merge the onboarding PR" }).getAttribute(
        "href",
      ),
    ).toBe("https://github.com/re-cinq/Otto/pull/216");
    expect(queryByRole("button", { name: "Retry onboarding" })).toBeNull();
  });

  it("shows the merge link as a button action apart from the sentence when the onboarding PR is open", () => {
    const { getByRole, getByText } = renderView({
      enabled: true,
      onboarding: {
        merged: false,
        pr_url: "https://github.com/re-cinq/Otto/pull/216",
        last_task: {
          id: "t2",
          status: "pr-created",
          failure_reason: null,
          in_flight: true,
        },
      },
    });
    const mergeLink = getByRole("link", { name: "Merge the onboarding PR" });
    const sentence = getByText(/won't pick tickets/);

    expect({
      classes: Array.from(mergeLink.classList),
      inRegion: getByRole("status").contains(mergeLink),
      sentenceHoldsLink: sentence.contains(mergeLink),
    }).toEqual({ classes: ["btn"], inRegion: true, sentenceHoldsLink: false });
  });

  it("links to the running onboarding task instead of offering a retry", () => {
    const { getByRole, queryByRole } = renderView({
      enabled: true,
      onboarding: {
        merged: false,
        pr_url: null,
        last_task: {
          id: "t3",
          status: "running",
          failure_reason: null,
          in_flight: true,
        },
      },
    });

    expect(
      getByRole("link", { name: "Onboarding is running" }).getAttribute("href"),
    ).toBe("/assembly-runs/t3");
    expect(queryByRole("button", { name: "Retry onboarding" })).toBeNull();
  });

  it("offers to onboard a repo that was never onboarded, without calling it a failure", () => {
    const { getByRole, queryByText, retryOnboarding } = renderView({
      enabled: true,
      onboarding: { merged: false, pr_url: null, last_task: null },
    });

    expect(queryByText(/Onboarding failed/)).toBeNull();
    fireEvent.click(getByRole("button", { name: "Onboard this repo" }));
    expect(retryOnboarding).toHaveBeenCalledTimes(1);
  });

  it("shows the running link as a secondary button outside the sentence while onboarding runs", () => {
    const { getByRole, getByText } = renderView({
      enabled: true,
      onboarding: {
        merged: false,
        pr_url: null,
        last_task: {
          id: "t3",
          status: "running",
          failure_reason: null,
          in_flight: true,
        },
      },
    });
    const runLink = getByRole("link", { name: "Onboarding is running" });
    const sentence = getByText(/won't pick tickets/);

    expect({
      classes: Array.from(runLink.classList),
      inRegion: getByRole("status").contains(runLink),
      sentenceHoldsLink: sentence.contains(runLink),
    }).toEqual({
      classes: ["btn", "btn-secondary"],
      inRegion: true,
      sentenceHoldsLink: false,
    });
  });

  it("keeps the failure reason in the sentence and the retry button outside it", () => {
    const { getByRole, getByText } = renderView({
      enabled: true,
      onboarding: {
        merged: false,
        pr_url: null,
        last_task: {
          id: "d5602eb8",
          status: "failed",
          failure_reason: "Git Repository is empty.",
          in_flight: false,
        },
      },
    });
    const sentence = getByText(/won't pick tickets/);
    const retryButton = getByRole("button", { name: "Retry onboarding" });

    expect({
      reasonInSentence: sentence.textContent?.includes(
        "Onboarding failed: Git Repository is empty.",
      ),
      classes: Array.from(retryButton.classList),
      inRegion: getByRole("status").contains(retryButton),
      sentenceHoldsButton: sentence.contains(retryButton),
    }).toEqual({
      reasonInSentence: true,
      classes: ["btn"],
      inRegion: true,
      sentenceHoldsButton: false,
    });
  });

  it("says no reason was recorded when the failed onboarding has no failure reason", () => {
    const { getByText } = renderView({
      enabled: true,
      onboarding: {
        merged: false,
        pr_url: null,
        last_task: {
          id: "t4",
          status: "failed",
          failure_reason: null,
          in_flight: false,
        },
      },
    });

    expect(getByText(/won't pick tickets/).textContent).toContain(
      "Onboarding failed: no reason was recorded.",
    );
  });

  it("keeps the not-onboarded sentence apart from the onboard button for a never onboarded repo", () => {
    const { getByRole, getByText } = renderView({
      enabled: true,
      onboarding: { merged: false, pr_url: null, last_task: null },
    });
    const sentence = getByText(/won't pick tickets/);
    const onboardButton = getByRole("button", { name: "Onboard this repo" });

    expect({
      sentenceSaysSo: sentence.textContent?.includes(
        "This repo has not been onboarded yet.",
      ),
      classes: Array.from(onboardButton.classList),
      inRegion: getByRole("status").contains(onboardButton),
      sentenceHoldsButton: sentence.contains(onboardButton),
    }).toEqual({
      sentenceSaysSo: true,
      classes: ["btn"],
      inRegion: true,
      sentenceHoldsButton: false,
    });
  });
});
