"use client";

import { useId, useState } from "react";
import PendingActionButton from "@/components/PendingActionButton";
import { SECRET_KEY_PATTERN } from "./repo-secrets-outcome";
import styles from "./SecretsCard.module.css";

interface AddSecretProps {
  /** Whether a cluster can take a secret now. */
  available: boolean;
  /** Sets the key and answers whether the route took it. */
  save: (key: string, value: string) => Promise<boolean>;
}

/** The two fields a secret is typed into. Neither has a form name, so the settings form around the card never carries a value. */
export default function AddSecret({ available, save }: AddSecretProps) {
  const typed = useTyped(save);
  const ready =
    available && SECRET_KEY_PATTERN.test(typed.name) && typed.value !== "";

  return (
    <div className={styles.add}>
      <TextField label="Key" value={typed.name} onChange={typed.setName} />
      <TextField label="Value" value={typed.value} onChange={typed.setValue} />
      <PendingActionButton
        action={typed.saveTyped}
        text="Save secret"
        pendingText="Saving…"
        className="btn"
        disabled={!ready}
      />
    </div>
  );
}

/** What is typed, emptied once a save was taken. */
function useTyped(save: AddSecretProps["save"]) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");

  async function saveTyped() {
    if (await save(name, value)) {
      setName("");
      setValue("");
    }
  }

  return { name, value, setName, setValue, saveTyped };
}

const FIELDS = {
  Key: {
    type: "text",
    placeholder: "npm-token",
    hint: "Letters, digits, - _ and . only. An existing key gets the new value.",
  },
  Value: {
    type: "password",
    placeholder: undefined,
    hint: "Sent once, sealed for the cluster. Lore keeps no copy.",
  },
} as const;

interface TextFieldProps {
  label: keyof typeof FIELDS;
  value: string;
  onChange: (value: string) => void;
}

function TextField(props: TextFieldProps) {
  const id = useId();
  const { hint, ...field } = FIELDS[props.label];

  return (
    <div className={styles.field}>
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        {...field}
        {...UNREMEMBERED}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <span className={styles.hint}>{hint}</span>
    </div>
  );
}

// The card sits inside the settings form: Enter in one of its fields must not save the settings.
function keepEnterFromTheForm(event: React.KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter") {
    event.preventDefault();
  }
}

/** What every field of the card carries: the browser neither remembers nor corrects what is typed, and Enter stays in the field. */
const UNREMEMBERED = {
  autoComplete: "off",
  spellCheck: false,
  onKeyDown: keepEnterFromTheForm,
} as const;
