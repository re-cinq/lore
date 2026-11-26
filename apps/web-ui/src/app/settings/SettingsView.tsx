import ThemeSwitcher from "@/components/ThemeSwitcher";
import CopyButton from "@/components/CopyButton";
import { SubmitButton } from "@/components/SubmitButton";
import SettingsLayout, {
  type SettingsNavItem,
} from "@/components/SettingsLayout";
import { SettingsCard } from "@/components/SettingsCard";
import { SettingsHeader } from "@/components/SettingsHeader";
import ApprovalGatesForm from "./ApprovalGatesForm";
import SlackPeopleForm from "./SlackPeopleForm";
import ContextModelForm from "./ContextModelForm";
import SessionLengthForm from "./SessionLengthForm";
import PackStatusCard from "./PackStatusCard";
import type { PackSync } from "@/lib/api/pack";
import GithubConnectSection, {
  type GithubInstallationRow,
} from "./GithubConnectSection";
import type { AppHealth } from "@/lib/api/github-installations";
import styles from "./SettingsView.module.css";

export interface SettingsApprovalConfig {
  required: boolean;
  label: string;
  auto_approve: string[];
  repos: Record<string, { required: boolean }>;
}

export interface SettingsViewProps {
  apiUrl: string;
  repoCount: number;
  totalTasks: number;
  tasksToday: number;
  approvalConfig: SettingsApprovalConfig;
  /** Newline-joined `owner/repo` list of per-repo approval overrides. */
  repoLines: string;
  /** Server actions wired to the forms ("actions up"). */
  saveSettings: (formData: FormData) => void | Promise<void>;
  saveApprovalConfig: (formData: FormData) => void | Promise<void>;
  /** The org setting `slack_users` as one `login id` pair per line. */
  slackPeopleLines: string;
  /** Lines the last save refused, shown back with the text as typed; empty when nothing was refused. */
  slackPeopleRejected: string[];
  saveSlackPeople: (formData: FormData) => void | Promise<void>;
  /** The org settings `context_llm_provider` and `context_llm_model`; empty when nothing is saved. */
  contextProvider: string;
  contextModel: string;
  saveContextModel: (formData: FormData) => void | Promise<void>;
  /** The org setting `session_length_hours`; empty when nothing is saved. */
  sessionLengthHours: string;
  saveSessionLength: (formData: FormData) => void | Promise<void>;
  /** What the last sync of the client's pack repo did; null while no pack is configured, which hides the Pack card. */
  packSync: PackSync | null;
  /** The web address of the GitHub this install talks to, for the Pack card's link to the pack repo. */
  githubWebUrl: string;
  syncPack: (formData: FormData) => void | Promise<void>;
  /** The GitHub accounts Lore is connected to (specs/4-ux-repo-onboarding FR-8). */
  githubInstallations: GithubInstallationRow[];
  /** Where an admin installs the GitHub App on another account; null while its slug is not configured. */
  githubInstallUrl: string | null;
  /** The start-up findings on the App's permissions and webhook (FR-146). */
  appHealth?: AppHealth | null;
}

const PACK_NAV_ITEM: SettingsNavItem = { id: "set-pack", label: "Pack" };

/** The sub-navigation, in the order the cards are shown; Pack once a pack is configured. */
const SETTINGS_NAV: SettingsNavItem[] = [
  { id: "set-appearance", label: "Appearance" },
  { id: "set-github", label: "GitHub" },
  { id: "set-platform", label: "Platform" },
  { id: "set-approval", label: "Approval gates" },
  { id: "set-slack", label: "Slack people" },
  { id: "set-session", label: "Sign-in session" },
  { id: "set-context", label: "Context builder" },
  { id: "set-install", label: "Developer install" },
];

/** Each section declares the slice of the settings it consumes in its own props type, so the whole bag is handed down and narrowed there rather than re-listed here. */
export default function SettingsView(props: SettingsViewProps) {
  return (
    <div>
      <SettingsHeader eyebrow="{org}" title="Settings" />
      <SettingsLayout nav={navFor(props.packSync)}>
        <AppearanceSection />
        <GithubConnectSection
          installations={props.githubInstallations}
          installUrl={props.githubInstallUrl}
          appHealth={props.appHealth}
        />
        <PlatformSections {...props} />
        <ApprovalGatesForm {...props} />
        <SlackPeopleForm {...props} />
        <ServiceForms {...props} />
        <InstallCommand {...props} />
      </SettingsLayout>
    </div>
  );
}

/** How lore-api itself behaves for everyone: how long a sign-in lasts, and the model the context builder writes with. */
function navFor(packSync: PackSync | null): SettingsNavItem[] {
  return packSync
    ? SETTINGS_NAV.flatMap((navItem) =>
        navItem.id === "set-platform" ? [navItem, PACK_NAV_ITEM] : [navItem],
      )
    : SETTINGS_NAV;
}

/** The platform card, then the client's pack repo when one is configured. */
function PlatformSections(props: SettingsViewProps) {
  const { packSync, syncPack, githubWebUrl } = props;

  return (
    <>
      <PlatformConfigForm {...props} />
      {packSync && (
        <PackStatusCard
          pack={packSync}
          githubWebUrl={githubWebUrl}
          syncPack={syncPack}
        />
      )}
    </>
  );
}

function ServiceForms(props: SettingsViewProps) {
  return (
    <>
      <SessionLengthForm {...props} />
      <ContextModelForm {...props} />
    </>
  );
}

/** Theme lives in the browser, so this section is the one part of Settings that is per-device rather than per-org. */
function AppearanceSection() {
  return (
    <SettingsCard
      id="set-appearance"
      title="Appearance"
      description="Stored in this browser only. Auto follows your operating system's light/dark setting."
    >
      <ThemeSwitcher />
    </SettingsCard>
  );
}

type PlatformStatsProps = Pick<
  SettingsViewProps,
  "repoCount" | "totalTasks" | "tasksToday"
>;

type PlatformConfigFormProps = PlatformStatsProps &
  Pick<SettingsViewProps, "apiUrl" | "saveSettings">;

/** The platform's numbers, then the URL every install needs. */
function PlatformConfigForm(props: PlatformConfigFormProps) {
  const { apiUrl, saveSettings } = props;

  return (
    <SettingsCard id="set-platform" title="Platform">
      <PlatformStats {...props} />
      <form action={saveSettings} className={`task-form ${styles.form}`}>
        <PlatformFields apiUrl={apiUrl} />
        <div className={styles.actions}>
          <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
        </div>
      </form>
    </SettingsCard>
  );
}

function PlatformStats(stats: PlatformStatsProps) {
  const { repoCount, totalTasks, tasksToday } = stats;

  return (
    <div className={styles.statsRow}>
      <StatCard label="Onboarded Repos" value={repoCount} />
      <StatCard label="Total Tasks" value={totalTasks} />
      <StatCard label="Tasks Today" value={tasksToday} />
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className={styles.statCard}>
      <div className={styles.statLabel}>{label}</div>
      <div className={styles.statValue}>{value}</div>
    </div>
  );
}

/** Each note says where the value is USED, not what it is — a reader on this page already knows what an API URL is, and needs to know which workflows break if it is wrong. */
function PlatformFields({ apiUrl }: Pick<SettingsViewProps, "apiUrl">) {
  return <ApiUrlField apiUrl={apiUrl} />;
}

function ApiUrlField({ apiUrl }: Pick<SettingsViewProps, "apiUrl">) {
  return (
    <>
      <label htmlFor="api_url">Lore API URL</label>
      <input
        id="api_url"
        name="api_url"
        defaultValue={apiUrl || ""}
        placeholder="https://your-lore-api.example.com"
        className={styles.monoInput}
      />
      <p className={styles.fieldNote}>
        The external URL for the MCP server API. Used by GitHub Actions
        workflows and local Claude Code for task delegation.
      </p>
    </>
  );
}

function InstallCommand({ apiUrl }: Pick<SettingsViewProps, "apiUrl">) {
  const command = installCommand(apiUrl);

  return (
    <SettingsCard
      id="set-install"
      title="Developer install"
      action={<CopyButton text={command} />}
    >
      <pre className={styles.installPre}>{command}</pre>
    </SettingsCard>
  );
}

function installCommand(apiUrl: string): string {
  return `git clone git@github.com:re-cinq/lore.git
cd lore && scripts/install.sh

git config --global lore.api-url ${apiUrl || "https://your-lore-api.example.com"}`;
}
