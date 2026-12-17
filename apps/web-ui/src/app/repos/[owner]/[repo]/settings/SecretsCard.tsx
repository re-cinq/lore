"use client";

import { useCallback, useEffect, useState } from "react";
import { SettingsCard } from "@/components/SettingsCard";
import AddSecret from "./AddSecret";
import SecretKeys from "./SecretKeys";
import {
  settling,
  type RepoSecrets,
  type SecretsOutcome,
} from "./repo-secrets-outcome";
import styles from "./SecretsCard.module.css";

export interface SecretsActions {
  read: () => Promise<SecretsOutcome>;
  save: (key: string, value: string) => Promise<SecretsOutcome>;
  remove: (key: string) => Promise<SecretsOutcome>;
}

interface SecretsCardProps extends SecretsActions {
  /** How long the card waits before it reads again while a change is on its way. */
  pollMs?: number;
}

interface View {
  /** Null until the first read answered. */
  secrets: RepoSecrets | null;
  /** Why the last call was refused. */
  said: string | null;
  /** What the last change did. */
  note: string | null;
  loaded: boolean;
}

const POLL_MS = 3000;

const USAGE = `config:
  secrets:
    - name: NPM_TOKEN
      ref: npm-token`;

/** A repository's agent secrets: the keys with their state, a way to set or replace one, and a way to remove one. A value is typed here and never shown again. */
export default function SecretsCard({
  pollMs = POLL_MS,
  ...actions
}: SecretsCardProps) {
  const { view, save, remove } = useSecrets(actions, pollMs);

  return (
    <SettingsCard
      id="set-secrets"
      title="Agent secrets"
      description="Tokens and passwords this repository's agents get as environment variables. A value can be replaced or removed here, and is never shown again."
      headingLevel={3}
    >
      <Body view={view} save={save} remove={remove} />
    </SettingsCard>
  );
}

interface BodyProps {
  view: View;
  save: (key: string, value: string) => Promise<boolean>;
  remove: (key: string) => Promise<boolean>;
}

function Body({ view, save, remove }: BodyProps) {
  const { secrets } = view;

  if (!view.loaded) {
    return <p className={styles.hint}>Reading the repository's secrets…</p>;
  }

  return (
    <>
      {secrets && <SecretKeys keys={secrets.keys} remove={remove} />}
      <Said view={view} />
      {secrets && <AddSecret available={secrets.available} save={save} />}
      {secrets && <Usage />}
    </>
  );
}

/** What the last change did, and one alert at most: the refusal of the last call, or else that no cluster can take a secret. */
function Said({ view }: { view: View }) {
  const alert = view.said ?? unavailableText(view.secrets);

  return (
    <>
      {view.note && (
        <p className={styles.note} aria-live="polite">
          {view.note}
        </p>
      )}
      {alert && (
        <p role="alert" className={styles.refusal}>
          {alert}
        </p>
      )}
    </>
  );
}

function unavailableText(secrets: RepoSecrets | null): string | null {
  return secrets !== null && !secrets.available
    ? "No cluster can take a secret right now. Try again in a minute."
    : null;
}

function Usage() {
  return (
    <>
      <p className={styles.hint}>
        An agent gets a secret when its file,{" "}
        <code>.lore/agents/&lt;agent&gt;.md</code>, names the key.{" "}
        <code>name</code> is the environment variable, <code>ref</code> the key:
      </p>
      <pre className={styles.usage}>{USAGE}</pre>
    </>
  );
}

const EMPTY: View = { secrets: null, said: null, note: null, loaded: false };

/** The card's state: what the last read listed, and what the last call said. A refused call keeps the list as it was. */
function useSecrets(actions: SecretsActions, pollMs: number) {
  const [view, setView] = useState<View>(EMPTY);
  const { read } = actions;
  const take = useCallback(
    (outcome: SecretsOutcome, note: (skipped: string[]) => string | null) =>
      setView((held) => nextView(held, outcome, note)),
    [],
  );

  useEffect(() => {
    void read().then((outcome) => take(outcome, () => null));
  }, [read, take]);
  useReadAgain(view, pollMs, () =>
    read().then((outcome) => take(outcome, () => view.note)),
  );

  return { view, ...useChanges(actions, take) };
}

function nextView(
  held: View,
  outcome: SecretsOutcome,
  note: (skipped: string[]) => string | null,
): View {
  return outcome.ok
    ? {
        secrets: outcome.secrets,
        said: null,
        note: note(outcome.skipped),
        loaded: true,
      }
    : { ...held, said: outcome.said, note: null, loaded: true };
}

type Take = (
  outcome: SecretsOutcome,
  note: (skipped: string[]) => string | null,
) => void;

function useChanges({ save, remove }: SecretsActions, take: Take) {
  return {
    save: async (key: string, value: string) => {
      const outcome = await save(key, value);

      take(outcome, (skipped) => savedNote(key, skipped));

      return outcome.ok;
    },
    remove: async (key: string) => {
      const outcome = await remove(key);

      take(outcome, () => `Removed ${key}.`);

      return outcome.ok;
    },
  };
}

function savedNote(key: string, skipped: string[]): string {
  return skipped.length === 0
    ? `Saved ${key}. It reaches the cluster within seconds, and the next run reads it.`
    : `Saved ${key}. These clusters could not take it now and were told to drop the key: ${skipped.join(", ")}.`;
}

/** Reads once more, after `pollMs`, while a change is still on its way. */
function useReadAgain(view: View, pollMs: number, readAgain: () => unknown) {
  const waiting = view.secrets !== null && settling(view.secrets);

  useEffect(() => {
    if (!waiting) {
      return undefined;
    }
    const timer = setTimeout(readAgain, pollMs);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new list is what starts the next wait; `readAgain` is a new function on every render.
  }, [waiting, view.secrets, pollMs]);
}
