import {
  type Check,
  type CheckStatus,
  passSummary,
  setupTriggerText,
} from "@/lib/enrollment";
import EnrollmentHelp from "./EnrollmentHelp";
import LocalSetupSteps from "./LocalSetupSteps";
import CopyButton from "./CopyButton";
import ReonboardButton from "./ReonboardButton";
import SetupWebhookButton from "./SetupWebhookButton";
import UpdateWorkflowsButton from "./UpdateWorkflowsButton";
import WorkflowUpdateStatusLine from "./WorkflowUpdateStatusLine";
import Icon from "./Icon";
import type { IconName } from "@/lib/icon-map";
import type { WorkflowUpdateStatus } from "@/lib/workflow-update-status";
import styles from "./EnrollmentSection.module.css";

const STATUS: Record<CheckStatus, { icon: IconName; color: string }> = {
  pass: { icon: "check", color: "var(--success)" },
  warn: { icon: "warning", color: "var(--warning)" },
  fail: { icon: "error", color: "var(--danger)" },
  unknown: { icon: "unknown", color: "var(--text-muted)" },
};

export interface EnrollmentSectionProps {
  checks: Check[];
  reonboardAction?: () => Promise<{ error?: string } | void>;
  setupWebhookAction?: () => Promise<{ error?: string } | void>;
  /** Present only when the page offers the workflow update: a person with write, an ingest workflow that is missing or stale (#4340). */
  updateWorkflowsAction?: () => Promise<{ error?: string } | void>;
  /** Where the workflow update stands, read where the page offers it; drawn as one line under the button, and kept once the button was pressed. */
  workflowUpdateStatus?: WorkflowUpdateStatus | null;
  /** This install's API URL, filled into the install command; absent when none is configured. */
  apiUrl?: string | null;
}

export default function EnrollmentSection(props: EnrollmentSectionProps) {
  return (
    <div className={`spec-card ${styles.section}`}>
      <EnrollmentHeader
        checks={props.checks}
        reonboardAction={props.reonboardAction}
      />
      {props.updateWorkflowsAction && (
        <UpdateWorkflowsButton action={props.updateWorkflowsAction} />
      )}
      <WorkflowUpdateStatusLine status={props.workflowUpdateStatus} />

      <div className={`meta ${styles.groupLabel}`}>Repo integration</div>
      <div className={styles.checks}>
        <CheckRows {...props} />
      </div>

      <LocalSetupSteps apiUrl={props.apiUrl} />
    </div>
  );
}

/** The section title, how many of the checks are green, and the update trigger when the page can act. */
function EnrollmentHeader({
  checks,
  reonboardAction,
}: Pick<EnrollmentSectionProps, "checks" | "reonboardAction">) {
  const { passed, total } = passSummary(checks);
  const triggerText = setupTriggerText(checks);

  return (
    <div className={styles.header}>
      <h3 className={styles.heading}>Enrollment</h3>
      <EnrollmentHelp />
      <span className={`meta ${styles.summary}`}>
        {passed}/{total} checks passing
      </span>
      <SetupProgress passed={passed} total={total} />
      {reonboardAction && triggerText ? (
        <ReonboardButton action={reonboardAction} text={triggerText} />
      ) : null}
    </div>
  );
}

/** How far through setup the repo is, as a bar; the figure beside it is the accessible reading. */
function SetupProgress({ passed, total }: { passed: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((passed / total) * 100);

  return (
    <span className={styles.progress} aria-hidden="true">
      <span
        className={styles.progressFill}
        style={{ ["--progress" as string]: `${pct}%` }}
      />
    </span>
  );
}

/** Every repo-integration check, each carrying whichever fix action applies to it. */
function CheckRows({
  checks,
  setupWebhookAction,
}: Pick<EnrollmentSectionProps, "checks" | "setupWebhookAction">) {
  return checks.map((check) => (
    <CheckRow
      key={check.id}
      check={check}
      setupWebhookAction={setupWebhookAction}
    />
  ));
}

interface CheckRowProps {
  check: Check;
  setupWebhookAction?: () => Promise<{ error?: string } | void>;
}

function CheckRow(props: CheckRowProps) {
  const { check } = props;

  return (
    <div className="enroll-row">
      <CheckStatusIcon status={check.status} />
      <span className={styles.label}>{check.label}</span>
      <span className="enroll-dots" />
      <CheckDetail check={check} />
      <SetupWebhookAction {...props} />
      <CheckCopy check={check} />
    </div>
  );
}

/** The pass/fail marker. Colour rides through a CSS variable rather than a class per status, so a new status needs a STATUS entry and no stylesheet change. */
function CheckStatusIcon({ status }: { status: Check["status"] }) {
  const shown = STATUS[status];

  return (
    <span
      className={styles.statusIcon}
      style={{ ["--status-color" as string]: shown.color }}
    >
      <Icon name={shown.icon} size={14} />
    </span>
  );
}

/** What this check found, and where to go look. Both are optional: a passing check usually has nothing to add, and saying so would be noise on every row. */
function CheckDetail({ check }: { check: Check }) {
  return (
    <>
      {check.detail && (
        <span className={`meta ${styles.detail}`}>{check.detail}</span>
      )}
      {check.link && (
        <a
          href={check.link.href}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.link}
        >
          {check.link.text}
        </a>
      )}
    </>
  );
}

function CheckCopy({ check }: { check: Check }) {
  if (!check.copy) {
    return null;
  }

  return (
    <span className={styles.copyUrl}>
      {check.copy.label && <span className="meta">{check.copy.label}:</span>}
      <code className={styles.copyUrlValue}>{check.copy.value}</code>
      <CopyButton text={check.copy.value} />
    </span>
  );
}

function SetupWebhookAction({
  check,
  setupWebhookAction,
}: {
  check: Check;
  setupWebhookAction?: () => Promise<{ error?: string } | void>;
}) {
  if (check.action?.kind !== "setup-webhook" || !setupWebhookAction) {
    return null;
  }

  return (
    <SetupWebhookButton action={setupWebhookAction} text={check.action.text} />
  );
}
