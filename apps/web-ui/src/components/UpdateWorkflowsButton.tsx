"use client";

import { useState } from "react";
import ActionForm from "@/components/ActionForm";
import styles from "./EnrollmentSection.module.css";

type Action = () => Promise<{ error?: string } | void>;

/** Asks for the repository's Lore workflow pull request now (#4340), for a person with write. It says beforehand that a pull request will be opened and afterwards that the request was taken: the pull request is opened by the stations, so there is no run to land on. */
export default function UpdateWorkflowsButton({ action }: { action: Action }) {
  const [requested, setRequested] = useState(false);
  const request: Action = async () => {
    const result = await action();

    if (result?.error) {
      return result;
    }
    setRequested(true);
  };

  return requested ? <Requested /> : <Offer request={request} />;
}

function Offer({ request }: { request: Action }) {
  return (
    <div className={styles.workflowUpdate}>
      <ActionForm action={request} pendingLabel="requesting…">
        Update workflows
      </ActionForm>
      <span className="meta">
        Opens a pull request with the current Lore workflows.
      </span>
    </div>
  );
}

function Requested() {
  return (
    <p role="status" className={`meta ${styles.workflowUpdate}`}>
      Workflow update requested. Lore opens the pull request, usually within a
      minute.
    </p>
  );
}
