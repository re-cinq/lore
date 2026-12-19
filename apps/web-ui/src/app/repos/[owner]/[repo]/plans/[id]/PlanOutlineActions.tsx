"use client";

import ConfirmedActionButton from "@/components/ConfirmedActionButton";
import { FormError } from "@/components/FormError";
import Icon from "@/components/Icon";
import { StatusPill } from "@/components/StatusPill";
import type { PlanStory } from "@/lib/api/plans";
import type { PlanPageState } from "@/lib/plan-page-state";
import ApprovePlanButton from "./ApprovePlanButton";
import RefineAllButton from "./RefineAllButton";
import ReopenPlanButton from "./ReopenPlanButton";
import ValidatePlanButton from "./ValidatePlanButton";
import type { PlanActions } from "./plan-actions";
import styles from "./PlanOutlineActions.module.scss";

interface PlanOutlineActionsProps extends Pick<
  PlanActions,
  | "approve"
  | "reopen"
  | "retrySpecWork"
  | "reworkSpecs"
  | "validate"
  | "refineAll"
> {
  state: PlanPageState;
  /** The outline's validation verdict; approval waits on it. */
  canApprove: boolean;
  /** How many sections hold settled input no refine has used. */
  sectionsWaiting: number;
  prUrl: string | null;
  prNumber: number | null;
  /** The PR's title as GitHub reports it; null names the PR by its number. */
  prTitle: string | null;
  /** Review threads on the PR nobody resolved yet; null when GitHub could not be asked. */
  prUnresolvedThreads: number | null;
  /** Why lore-api refused the last Refine: the Refine button sits in its section, often far below, so the outline says it. */
  refusal?: string | null;
  /** The plan's user story; null while it could not be read, which the outline words as no story linked. */
  story: PlanStory | null;
}

const APPROVABLE: ReadonlySet<PlanPageState> = new Set([
  "writing",
  "reopened",
  "refining",
  "answering",
  "validating",
]);

const STILL_REFINING = "The planning agent is still refining a section";
const STILL_VALIDATING = "The validator is reading the plan";

const RETRY = {
  title: "Retry the spec work?",
  body: "A fresh spec pass starts from the approved plan: it analyses which specs change, writes them and opens the spec PR.",
  confirmLabel: "Retry",
  tone: "accent",
} as const;

const REWORK = {
  title: "Rework the specs from the review?",
  body: "The spec writer reads the PR's unresolved review comments, amends the specs on the same branch, and sends anything that contradicts the plan back to the plan as questions for its people.",
  confirmLabel: "Rework",
  tone: "accent",
} as const;

// What the spec PR is to the plan's people right now, worded as the section's title.
const SPEC_PR_TITLES: Partial<Record<PlanPageState, string>> = {
  "spec-pr-open": "Spec waiting for review",
  reopened: "Spec PR updated on the next approval",
  delivered: "Spec merged",
};

/** The plan's user story first, then the action the plan's state calls for, drawn under the outline: why a Refine was refused, validate and approve while writing, reopen or retry once approved, and the spec PR wherever one exists. */
export default function PlanOutlineActions(props: PlanOutlineActionsProps) {
  return (
    <div className={styles.actions}>
      <StoryLink story={props.story} />
      <FormError message={props.refusal} />
      <SpecPr {...props} />
      <StateAction {...props} />
    </div>
  );
}

// The issue the plan's people read it for, opened in a new tab so the plan stays where it is.
function StoryLink({ story }: Pick<PlanOutlineActionsProps, "story">) {
  if (!story?.issueUrl) {
    return <StoryPlaceholder />;
  }

  return (
    <a
      className={styles.story}
      href={story.issueUrl}
      target="_blank"
      rel="noopener noreferrer"
    >
      <Icon name="issue" size={14} inline />
      Linked to #{story.issueNumber}
      <Icon name="external" size={14} inline />
    </a>
  );
}

function StoryPlaceholder() {
  return (
    <p className={`meta ${styles.story}`}>
      <Icon name="issue" size={14} inline />
      No user story linked
    </p>
  );
}

// The PR as a section of its own: a title that says what it waits for, then the PR by name, opened in a new tab so the plan stays where it is, how many review threads still wait on someone, and the rework while it waits.
function SpecPr(props: PlanOutlineActionsProps) {
  const { state, prUrl, prNumber, prTitle, prUnresolvedThreads } = props;

  if (!prUrl) {
    return null;
  }

  return (
    <section className={styles.specPr} aria-labelledby="spec-pr-title">
      <p id="spec-pr-title" className={`meta ${styles.title}`}>
        <Icon name="review" size={14} inline />
        {SPEC_PR_TITLES[state] ?? "Spec PR"}
      </p>
      <SpecPrLink href={prUrl} prNumber={prNumber} prTitle={prTitle} />
      <ReviewState state={state} count={prUnresolvedThreads} />
      <ReworkSpecs state={state} reworkSpecs={props.reworkSpecs} />
    </section>
  );
}

// Only a PR waiting for review has a review to rework from; a merged or revised one does not.
function ReworkSpecs({
  state,
  reworkSpecs,
}: Pick<PlanOutlineActionsProps, "state" | "reworkSpecs">) {
  if (state !== "spec-pr-open") {
    return null;
  }

  return (
    <div className={styles.rework}>
      <ConfirmedActionButton
        action={reworkSpecs}
        label="Rework the specs from the review"
        question={REWORK}
      />
    </div>
  );
}

type SpecPrLinkProps = Pick<PlanOutlineActionsProps, "prNumber" | "prTitle"> & {
  href: string;
};

function SpecPrLink({ href, prNumber, prTitle }: SpecPrLinkProps) {
  return (
    <a
      className={styles.pr}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      <span className={styles.prTitle}>
        {prTitle ?? `Spec PR #${prNumber}`}
      </span>
      <Icon name="external" size={14} className={styles.external} />
    </a>
  );
}

// How the review stands, as a pill: green once nothing is open, amber while someone still waits.
function ReviewState({
  state,
  count,
}: {
  state: PlanPageState;
  count: number | null;
}) {
  const text = unresolvedThreadsText(state, count);

  return text ? (
    <StatusPill label={text} tone={count === 0 ? "ok" : "warn"} />
  ) : null;
}

// A clean PR is worth saying only while it waits for review; a merged one with nothing open says nothing.
function unresolvedThreadsText(
  state: PlanPageState,
  count: number | null,
): string | null {
  if (count === null) {
    return null;
  }

  if (count === 0) {
    return state === "spec-pr-open" ? "No unresolved comments" : null;
  }

  return count === 1 ? "1 unresolved comment" : `${count} unresolved comments`;
}

function StateAction(props: PlanOutlineActionsProps) {
  return APPROVABLE.has(props.state) ? (
    <DraftActions {...props} />
  ) : (
    <ApprovedActions {...props} />
  );
}

function DraftActions(props: PlanOutlineActionsProps) {
  const { state, canApprove, approve, prNumber } = props;
  const waitingOn = draftWaitingOn(state);

  return (
    <>
      <SectionTools {...props} waitingOn={waitingOn} />
      <ApprovePlanButton
        canApprove={canApprove}
        approve={approve}
        waitingOn={waitingOn}
        updatesPr={state === "reopened" ? prNumber : null}
      />
    </>
  );
}

function SectionTools(props: PlanOutlineActionsProps & { waitingOn?: string }) {
  const { sectionsWaiting, refineAll, validate, waitingOn } = props;

  return (
    <>
      <RefineAllButton
        count={sectionsWaiting}
        refineAll={refineAll}
        waitingOn={waitingOn}
      />
      <ValidatePlanButton validate={validate} waitingOn={waitingOn} />
    </>
  );
}

// What, if anything, holds up both draft actions while the outline still moves on its own.
function draftWaitingOn(state: PlanPageState): string | undefined {
  if (state === "validating") {
    return STILL_VALIDATING;
  }

  return state === "refining" ? STILL_REFINING : undefined;
}

function ApprovedActions({
  state,
  reopen,
  retrySpecWork,
}: PlanOutlineActionsProps) {
  return (
    <>
      {state === "spec-work-failed" && (
        <ConfirmedActionButton
          action={retrySpecWork}
          label="Retry the spec work"
          question={RETRY}
        />
      )}
      <ReopenPlanButton state={state} reopen={reopen} />
    </>
  );
}
