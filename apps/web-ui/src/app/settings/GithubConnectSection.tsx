import Icon from "@/components/Icon";
import { SettingsCard } from "@/components/SettingsCard";
import type {
  AppHealth,
  GithubInstallationEntry,
} from "@/lib/api/github-installations";
import styles from "./GithubConnectSection.module.css";

export type GithubInstallationRow = GithubInstallationEntry;

export interface GithubConnectSectionProps {
  /** The connected accounts, as GET /api/github/installations lists them. */
  installations: GithubInstallationRow[];
  /** Where an admin installs the GitHub App on another account; null when the App's slug is not configured. */
  installUrl: string | null;
  /** What lore-api's start-up check found missing on the App (FR-146); absent when it could not be read. */
  appHealth?: AppHealth | null;
}

type InstallationListProps = Pick<
  GithubConnectSectionProps,
  "installations" | "appHealth"
>;

interface InstallationRowProps {
  installation: GithubInstallationRow;
  appHealth?: AppHealth | null;
}

/** The Connect GitHub section of the settings page (specs/4-ux-repo-onboarding FR-8): the accounts Lore can serve repos for. */
export default function GithubConnectSection({
  installations,
  installUrl,
  appHealth,
}: GithubConnectSectionProps) {
  return (
    <SettingsCard
      id="set-github"
      title="GitHub"
      action={installUrl && <InstallLink href={installUrl} />}
    >
      <SectionDescription />
      <AppHealthWarnings appHealth={appHealth} />
      <InstallationList installations={installations} appHealth={appHealth} />
    </SettingsCard>
  );
}

function InstallLink({ href }: { href: string }) {
  return (
    <a href={href} className={styles.installLink}>
      Install on another account
    </a>
  );
}

function SectionDescription() {
  return (
    <p className={styles.description}>
      Accounts the Lore GitHub App is installed on. Repositories under these
      accounts can be onboarded without setting an installation ID by hand.
    </p>
  );
}

/** One line per App permission or webhook setting lore-api found missing; nothing before the check has run. */
function AppHealthWarnings({
  appHealth,
}: Pick<GithubConnectSectionProps, "appHealth">) {
  if (!appHealth?.checked) {
    return null;
  }

  return (
    <ul>
      {appHealth.missing_permissions.map((permission) => (
        <li key={permission}>The App lacks the permission {permission}</li>
      ))}
      {appHealth.webhook_url_set === false && (
        <li>The App has no webhook address</li>
      )}
    </ul>
  );
}

/** The connected accounts, or the sentence that says there are none yet. */
function InstallationList({ installations, appHealth }: InstallationListProps) {
  if (installations.length === 0) {
    return <FirstConnectionPrompt />;
  }

  return (
    <ul className={styles.list}>
      {installations.map((installation) => (
        <InstallationRow
          key={rowKey(installation)}
          installation={installation}
          appHealth={appHealth}
        />
      ))}
    </ul>
  );
}

function rowKey(installation: GithubInstallationRow): string {
  return `${installation.connection_state ?? "recorded"}:${installation.account_login}`;
}

function FirstConnectionPrompt() {
  return (
    <p className={styles.empty}>
      Lore is not connected to any GitHub account yet.
    </p>
  );
}

/** One account: who it is, what kind, which repos, and whether it is live. */
function InstallationRow({ installation, appHealth }: InstallationRowProps) {
  const detail = accountDetail(installation, appHealth);

  return (
    <li className={styles.row}>
      <span className={styles.avatar} aria-hidden="true">
        <Icon name="github" size={18} />
      </span>
      <span className={styles.account}>
        <span className={styles.login}>{installation.account_login}</span>
        {detail !== "" && <span className={styles.detail}>{detail}</span>}
      </span>
      <StatusBadge installation={installation} />
    </li>
  );
}

function accountDetail(
  installation: GithubInstallationRow,
  appHealth: AppHealth | null | undefined,
): string {
  if (!("installation_id" in installation)) {
    return "";
  }

  const base = `${installation.account_type} · ${installation.repository_selection} repos`;

  if (installation.suspended_at !== null) {
    return `${base} · skipped while suspended`;
  }

  return membersVerified(appHealth)
    ? `${base} · Members (read) verified`
    : base;
}

/** True once the start-up check ran and found the Members (read) permission present. */
function membersVerified(appHealth: AppHealth | null | undefined): boolean {
  return (
    appHealth?.checked === true &&
    !appHealth.missing_permissions.includes("members")
  );
}

function StatusBadge({
  installation,
}: {
  installation: GithubInstallationRow;
}) {
  if (!("installation_id" in installation)) {
    return <span className={styles.notConnected}>Not connected</span>;
  }

  const suspended = installation.suspended_at !== null;

  return (
    <span className={suspended ? styles.suspended : styles.installed}>
      {suspended ? "Suspended" : "Installed"}
    </span>
  );
}
