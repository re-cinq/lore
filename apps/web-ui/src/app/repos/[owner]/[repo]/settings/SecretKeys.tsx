"use client";

import { useState } from "react";
import PendingActionButton from "@/components/PendingActionButton";
import type { RepoSecrets } from "./repo-secrets-outcome";
import styles from "./SecretsCard.module.css";

type KeyRow = RepoSecrets["keys"][number];

/** Removes one key and answers whether the route took it. */
export type RemoveKey = (key: string) => Promise<boolean>;

const STATE_TEXT: Record<Exclude<KeyRow["state"], "failed">, string> = {
  set: "Set",
  setting: "On its way to the cluster…",
  removing: "Being removed…",
};

/** The repository's keys with their state and a way to remove each; never a value. */
export default function SecretKeys(props: {
  keys: KeyRow[];
  remove: RemoveKey;
}) {
  return props.keys.length === 0 ? (
    <p role="status" className={styles.hint}>
      No secret is set for this repository.
    </p>
  ) : (
    <table className={styles.keys}>
      <KeysHead />
      <tbody>
        {props.keys.map((row) => (
          <KeyLine key={row.key} row={row} remove={props.remove} />
        ))}
      </tbody>
    </table>
  );
}

function KeysHead() {
  return (
    <thead>
      <tr>
        <th scope="col">Key</th>
        <th scope="col">State</th>
        <td />
      </tr>
    </thead>
  );
}

function KeyLine({ row, remove }: { row: KeyRow; remove: RemoveKey }) {
  const failed = row.state === "failed";

  return (
    <tr>
      <td>
        <code>{row.key}</code>
      </td>
      <td className={failed ? styles.failed : undefined}>{stateText(row)}</td>
      <td>
        <RemoveControl name={row.key} remove={remove} />
      </td>
    </tr>
  );
}

function stateText(row: KeyRow): string {
  return row.state === "failed"
    ? `Failed: ${row.error ?? "the cluster could not take it"}`
    : STATE_TEXT[row.state];
}

/** Removing a key stops every agent that names it, so it takes a second click. */
function RemoveControl({ name, remove }: { name: string; remove: RemoveKey }) {
  const [asking, setAsking] = useState(false);

  return (
    <div className={styles.actions}>
      {asking ? (
        <Confirm name={name} remove={remove} cancel={() => setAsking(false)} />
      ) : (
        <button
          type="button"
          className="btn"
          aria-label={`Remove ${name}`}
          onClick={() => setAsking(true)}
        >
          Remove
        </button>
      )}
    </div>
  );
}

interface ConfirmProps {
  name: string;
  remove: RemoveKey;
  cancel: () => void;
}

function Confirm(props: ConfirmProps) {
  return (
    <>
      <PendingActionButton
        action={() => confirmed(props)}
        text={`Yes, remove ${props.name}`}
        pendingText="Removing…"
        className="btn"
      />
      <button type="button" className="btn" onClick={props.cancel}>
        Cancel
      </button>
    </>
  );
}

// The row goes back to its Remove button whatever the route answered: the key's state says the rest.
async function confirmed({ name, remove, cancel }: ConfirmProps) {
  await remove(name);
  cancel();
}
