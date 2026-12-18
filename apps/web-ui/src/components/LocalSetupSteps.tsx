// The half of enrollment nobody can verify for you: the commands a developer runs once per machine.
import CopyButton from "./CopyButton";
import styles from "./EnrollmentSection.module.css";

const NPX_SETUP = "npx -y @re-cinq/lore-mcp@latest setup";

/** The one command that installs Lore: this install's API URL filled in when known, otherwise bare, since `setup` asks for it. */
export function npxSetupCommand(apiUrl?: string | null): string {
  return apiUrl ? `LORE_API_URL=${shellQuote(apiUrl)} ${NPX_SETUP}` : NPX_SETUP;
}

/** The stored URL is free text: leave plain URLs readable, single-quote anything the shell would interpret. */
function shellQuote(value: string): string {
  return /^[A-Za-z0-9._~:/@%+=,-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

/** Step 2 is what eventually flips the MCP check green. */
export default function LocalSetupSteps({
  apiUrl,
}: {
  apiUrl?: string | null;
}) {
  return (
    <>
      <div className={`meta ${styles.groupLabel}`}>Your local setup</div>
      <SetupSteps apiUrl={apiUrl} />
      <p className={`meta ${styles.footnote}`}>
        These run on your machine and aren&apos;t auto-verified — completing
        step 2 flips <strong>Used locally via MCP</strong> green once a session
        summary is recorded.
      </p>
    </>
  );
}

/** The three commands a developer runs once per machine. Ordered because they depend on each other — the install registers the MCP server the second step then loads. */
function SetupSteps({ apiUrl }: { apiUrl?: string | null }) {
  return (
    <ol className={styles.steps}>
      <Step {...installStep(apiUrl)} />
      <Step
        label="Open this repo and start Claude Code — org context loads automatically."
        command="claude"
      />
      <Step
        label="Verify context loads."
        command={'claude "how do we handle auth in this repo?"'}
      />
    </ol>
  );
}

function installStep(apiUrl?: string | null): StepProps {
  return {
    label:
      "Install Lore (once per machine) — configures the MCP server, skills, hooks, statusline, and agent ID.",
    note: "Needs Node.js 22 or newer, git, and the Claude Code CLI. Idempotent — safe to re-run.",
    command: npxSetupCommand(apiUrl),
  };
}

interface StepProps {
  label: string;
  note?: string;
  command: string;
}

function Step({ label, note, command }: StepProps) {
  return (
    <li className={styles.step}>
      <div className={styles.stepLabel}>{label}</div>
      {note && <div className={`meta ${styles.stepNote}`}>{note}</div>}
      <CommandRow command={command} />
    </li>
  );
}

function CommandRow({ command }: { command: string }) {
  return (
    <div className={styles.commandRow}>
      <pre className={styles.command}>{command}</pre>
      <CopyButton text={command} />
    </div>
  );
}
