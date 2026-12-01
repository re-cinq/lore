"use client";

import { useActionState, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { SettingsHeader } from "@/components/SettingsHeader";
import Icon from "@/components/Icon";
import TestCommandsSetup from "../repos/[owner]/[repo]/specs/TestCommandsSetup";
import styles from "./OnboardView.module.css";

export type OnboardState = { error?: string; fullName?: string } | null;

export interface OnboardViewProps {
  /** Already-onboarded repos, used for the "Already onboarded: …" hint. */
  onboarded: { full_name: string }[];
  /** Repos the GitHub App can access that are not onboarded yet; the picker's suggestions. */
  available?: { full_name: string }[];
  /** Server action wired to the onboard form ("actions up"). */
  onboardRepoAction: (
    prev: OnboardState,
    formData: FormData,
  ) => Promise<OnboardState>;
}

/** What onboarding does to the target repository: the PR's files, the variable and secret it sets, and the first ingestion it starts. */
const ONBOARDING_STEPS = [
  { file: "CLAUDE.md, AGENTS.md", what: "Conventions and context for agents" },
  { file: "PR template", what: "What every pull request describes" },
  { file: "CI workflows", what: "Ingest and test tracing on push to main" },
  {
    file: "LORE_INGEST_URL variable, LORE_INGEST_TOKEN secret",
    what: "Set on the repo on every run, not through the PR",
  },
  {
    file: "First ingestion",
    what: "Started by dispatching the ingest workflows",
  },
];

const ONBOARD_LEDE =
  "Lore opens a PR on the target repo. Once it merges, the first ingest runs and Claude Code sessions in that repo pick up its context.";

const HEADER = (
  <SettingsHeader
    eyebrow="{work}"
    title="Add a repository"
    lede={ONBOARD_LEDE}
  />
);

/** Onboarding view; pure render with onboardRepoAction callback (no data access). */
export default function OnboardView({
  onboarded,
  available,
  onboardRepoAction,
}: OnboardViewProps) {
  const [state, formAction] = useActionState(onboardRepoAction, null);
  const fieldKey = state?.fullName ?? "";

  return (
    <div className={styles.page}>
      {HEADER}
      <form action={formAction} className={`task-form ${styles.card}`}>
        <RepoField key={fieldKey} state={state} available={available} />
        <PrFiles />
        <FormFooter onboarded={onboarded} />
      </form>
      <TestCommandsSetup />
    </div>
  );
}

const REPO_LABEL =
  "Add a repository — available across active connected installations";

interface RepoFieldProps {
  state: OnboardState;
  available?: { full_name: string }[];
}

/** The one thing this form asks for. Refills itself from the rejected value so a typo is corrected rather than retyped; a suggestion pill fills it too. */
function RepoField({ state, available }: RepoFieldProps) {
  const error = state?.error;
  const [value, setValue] = useState(state?.fullName ?? "");

  return (
    <div className={styles.field}>
      <label htmlFor="full_name">{REPO_LABEL}</label>
      <RepoInputBox value={value} onChange={setValue} error={error} />
      <Suggestions available={available} onPick={setValue} />
      <RepoFeedback error={error} />
    </div>
  );
}

interface RepoInputBoxProps {
  value: string;
  onChange: (value: string) => void;
  error?: string;
}

function RepoInputBox({ value, onChange, error }: RepoInputBoxProps) {
  const invalidClass = error ? ` ${styles.invalid}` : "";

  return (
    <span className={`${styles.inputWrap}${invalidClass}`}>
      <Icon name="github" size={18} className={styles.inputIcon} />
      <RepoInput value={value} onChange={onChange} invalid={Boolean(error)} />
    </span>
  );
}

interface RepoInputProps {
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}

function RepoInput({ value, onChange, invalid }: RepoInputProps) {
  return (
    <input
      id="full_name"
      type="text"
      name="full_name"
      required
      placeholder="re-cinq/my-service"
      pattern="[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+"
      title="Format: owner/repo"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-invalid={invalid || undefined}
    />
  );
}

interface SuggestionsProps {
  available?: { full_name: string }[];
  onPick: (fullName: string) => void;
}

/** Clickable repository pills across every active connected installation. */
function Suggestions({ available, onPick }: SuggestionsProps) {
  if (!available?.length) {
    return null;
  }

  return (
    <div className={styles.suggestions}>
      <span className={styles.suggestLabel}>Suggestions:</span>
      {available.map(({ full_name }) => (
        <SuggestionPill key={full_name} fullName={full_name} onPick={onPick} />
      ))}
    </div>
  );
}

function SuggestionPill({
  fullName,
  onPick,
}: {
  fullName: string;
  onPick: (fullName: string) => void;
}) {
  return (
    <button
      type="button"
      className={`${styles.repoPill} ${styles.suggestionPill}`}
      onClick={() => onPick(fullName)}
    >
      {fullName}
    </button>
  );
}

function RepoFeedback({ error }: { error?: string }) {
  return error ? <RepoError message={error} /> : <RepoHint />;
}

/** The refusal in place of the hint, so it sits under the field it is about. */
function RepoError({ message }: { message: string }) {
  return (
    <p role="alert" className={styles.error}>
      <Icon name="warning" size={14} />
      {message}
    </p>
  );
}

function RepoHint() {
  return (
    <p className={styles.hint}>
      Format: <code>owner/name</code>. The GitHub App must have access to this
      repo.
    </p>
  );
}

function PrFiles() {
  return (
    <div className={styles.field}>
      <span className={styles.groupLabel}>Onboarding does</span>
      <ul className={styles.files}>
        {ONBOARDING_STEPS.map(({ file, what }) => (
          <li key={file} className={styles.fileCard}>
            <span className={styles.fileName}>{file}</span>
            <span className={styles.fileWhat}>{what}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Lists what is already onboarded beside the submit — the commonest reason an attempt is refused. */
function FormFooter({ onboarded }: Pick<OnboardViewProps, "onboarded">) {
  return (
    <div className={styles.footer}>
      {onboarded.length > 0 && <OnboardedList onboarded={onboarded} />}
      <SubmitButton
        className={`btn ${styles.submit}`}
        pendingLabel="Onboarding…"
      >
        Open onboarding PR
        <Icon name="arrowRight" size={16} />
      </SubmitButton>
    </div>
  );
}

function OnboardedList({ onboarded }: Pick<OnboardViewProps, "onboarded">) {
  return (
    <p className={styles.onboarded}>
      Already onboarded:
      {onboarded.map((repo) => (
        <span key={repo.full_name} className={styles.repoPill}>
          {repo.full_name}
        </span>
      ))}
    </p>
  );
}
