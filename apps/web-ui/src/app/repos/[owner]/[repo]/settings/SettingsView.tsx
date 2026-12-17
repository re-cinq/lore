"use client";
import SettingsFormShell, { type SaveAction } from "./SettingsFormShell";
import ScheduleCards from "./ScheduleCards";
import type { MirrorMove } from "./mirror-move-outcome";
import SettingsHelp from "./SettingsHelp";
import { SubmitButton } from "@/components/SubmitButton";
import { type SettingsNavItem } from "@/components/SettingsLayout";
import { SettingsCard } from "@/components/SettingsCard";
import type { components } from "@/lib/api/schema";
import styles from "./page.module.css";
import BaseImageSelector from "../agents/BaseImageSelector";
import RunPolicyFields from "./RunPolicyFields";

export type RepoSettingsShape = NonNullable<
  components["schemas"]["Repo"]["settings"]
>;

import MarkOnboardedButton from "./MarkOnboardedButton";
import SecretsCard, { type SecretsActions } from "./SecretsCard";

type LinkedBase = { kb_id: string; name: string };

export interface SettingsViewProps {
  fullName: string;
  team: string;
  settings: RepoSettingsShape;
  allRepos: { full_name: string }[];
  /** Utopia knowledge bases no repository mirrors, which this repository may link. */
  allBases: LinkedBase[];
  saveAction: SaveAction;
  moveMirror: MirrorMove;
  /** Reads and changes the repository's agent secrets. */
  secrets: SecretsActions;
  /** Present only while the repository is not onboarded. */
  markOnboarded?: () => Promise<string | null>;
}

/** Says what this tab covers, so a reader knows before scrolling which settings live here and which live on a sibling tab. */
const SETTINGS_LEDE =
  "Per-repo general configuration: routing, trust, cross-repo context, and the daily Slack digest.";

/** The sub-navigation, in the order the cards are shown. */
const SETTINGS_NAV: SettingsNavItem[] = [
  { id: "set-general", label: "General" },
  { id: "set-policy", label: "Run policy" },
  { id: "set-cross-repo", label: "Cross-repo context" },
  { id: "set-digest", label: "Daily digest" },
  { id: "set-release", label: "Mirror and releases" },
  { id: "set-secrets", label: "Agent secrets" },
];

export default function SettingsView(props: SettingsViewProps) {
  const { fullName, saveAction } = props;

  return (
    <SettingsFormShell
      fullName={fullName}
      saveAction={saveAction}
      title="Settings"
      help={<SettingsHelp />}
      lede={SETTINGS_LEDE}
      nav={SETTINGS_NAV}
    >
      <SettingsSections {...props} />
      <div className={styles.saveRow}>
        <SubmitButton pendingLabel="Saving…">Save Settings</SubmitButton>
      </div>
    </SettingsFormShell>
  );
}

type SettingsSectionsProps = Pick<
  SettingsViewProps,
  | "team"
  | "settings"
  | "allRepos"
  | "allBases"
  | "moveMirror"
  | "secrets"
  | "markOnboarded"
>;

/** The form's section cards, top to bottom. */
function SettingsSections(props: SettingsSectionsProps) {
  const { team, settings, allRepos } = props;

  return (
    <>
      <GeneralFields team={team} settings={settings} />
      <RunPolicyFields settings={settings} />
      <CrossRepoField
        allRepos={allRepos}
        allBases={props.allBases}
        selectedRepos={settings.cross_repo_repos ?? []}
        selectedBases={settings.cross_repo_kbs ?? []}
      />
      <ScheduleCards settings={settings} moveMirror={props.moveMirror} />
      <SecretsCard {...props.secrets} />
      {props.markOnboarded && (
        <MarkOnboardedButton mark={props.markOnboarded} />
      )}
    </>
  );
}

type GeneralFieldsProps = Pick<SettingsViewProps, "team" | "settings">;

/** The free-text settings, in the order they are shown. `name` is the form field the server action reads, so it is also the key each value is looked up under. */
const GENERAL_FIELDS = [
  { label: "Team", name: "team", placeholder: "e.g. platform, payments" },
  {
    label: "Slack Channel ID",
    name: "slack_channel_id",
    placeholder: "C0123456789",
  },
  {
    label: "Dispatch Label",
    name: "dispatch_label",
    placeholder: "lore (default)",
  },
];

/** Routing: who owns the repo, and where it talks. */
function GeneralFields({ team, settings }: GeneralFieldsProps) {
  const values = generalValues({ team, settings });

  return (
    <SettingsCard
      id="set-general"
      title="General"
      description="Who owns this repository and where Lore posts about it."
      headingLevel={3}
    >
      {GENERAL_FIELDS.map((field) => (
        <TextField key={field.name} {...field} value={values[field.name]} />
      ))}
      <BaseImageField settings={settings} />
    </SettingsCard>
  );
}

function BaseImageField({ settings }: { settings: RepoSettingsShape }) {
  const baseImage =
    (settings as RepoSettingsShape & { base_image?: string | null })
      .base_image ?? null;

  return (
    <div className={styles.field}>
      <label htmlFor="setting-base_image">Base image</label>
      <BaseImageSelector value={baseImage} />
    </div>
  );
}

/** The value each free-text field shows, keyed by the form `name` the server action reads. */
function generalValues(props: GeneralFieldsProps): Record<string, string> {
  const { slackChannelId, dispatchLabel } = textFieldDefaults(props.settings);

  return {
    team: props.team,
    slack_channel_id: slackChannelId,
    dispatch_label: dispatchLabel,
  };
}

function textFieldDefaults(settings: RepoSettingsShape) {
  return {
    slackChannelId: settings.slack_channel_id ?? "",
    dispatchLabel: settings.dispatch_label ?? "",
  };
}

interface TextFieldProps {
  label: string;
  name: string;
  value: string;
  placeholder: string;
}

/** A labelled free-text setting. Uncontrolled on purpose: the form posts to a server action, so the browser holds the edits and a re-render cannot discard what the reader typed. */
function TextField({ label, name, value, placeholder }: TextFieldProps) {
  return (
    <div className={styles.field}>
      <label htmlFor={`setting-${name}`}>{label}</label>
      <input
        id={`setting-${name}`}
        name={name}
        defaultValue={value}
        placeholder={placeholder}
      />
    </div>
  );
}

type CrossRepoFieldProps = Pick<SettingsViewProps, "allRepos" | "allBases"> & {
  selectedRepos: string[];
  selectedBases: LinkedBase[];
};

const CROSS_REPO_HINT =
  "Hold Cmd/Ctrl to select multiple. Linked repos automatically get this repo added to their cross-repo list; knowledge bases are linked one way and come from Utopia bases no repository mirrors.";

/** Repository links are bidirectional — adding a repo here adds this repo to theirs — so that is a two-sided edit wearing a one-sided control; base links go one way. */
function CrossRepoField(props: CrossRepoFieldProps) {
  const { allRepos, allBases, selectedRepos, selectedBases } = props;

  return (
    <SettingsCard
      id="set-cross-repo"
      title="Cross-repo context"
      description="Repositories and Utopia knowledge bases whose context sessions in this one also search."
      headingLevel={3}
    >
      <CrossRepoSelect allRepos={allRepos} selectedRepos={selectedRepos} />
      <BaseSelect
        offered={offeredBases(allBases, selectedBases)}
        selected={selectedBases}
      />
      <span className={styles.hint}>{CROSS_REPO_HINT}</span>
    </SettingsCard>
  );
}

/** The workspace's bases plus any stored base the workspace no longer lists, so saving does not drop it. */
function offeredBases(
  allBases: LinkedBase[],
  selected: LinkedBase[],
): LinkedBase[] {
  const listed = new Set(allBases.map((base) => base.kb_id));

  return [...allBases, ...selected.filter((base) => !listed.has(base.kb_id))];
}

function CrossRepoSelect({
  allRepos,
  selectedRepos,
}: Pick<CrossRepoFieldProps, "allRepos" | "selectedRepos">) {
  return (
    <div className={styles.field}>
      <label htmlFor="setting-cross_repo_repos">Repos to include</label>
      <select
        id="setting-cross_repo_repos"
        name="cross_repo_repos"
        multiple
        size={Math.min(Math.max(allRepos.length, 1), 6)}
        defaultValue={selectedRepos}
      >
        <RepoOptions allRepos={allRepos} />
      </select>
    </div>
  );
}

/** Carries each base's name in a hidden field beside the select, because the form posts only the ids. */
function BaseSelect(props: { offered: LinkedBase[]; selected: LinkedBase[] }) {
  const { offered, selected } = props;

  return offered.length === 0 ? null : (
    <div className={styles.field}>
      <label htmlFor="setting-cross_repo_kbs">
        Utopia knowledge bases to include
      </label>
      <select
        id="setting-cross_repo_kbs"
        name="cross_repo_kbs"
        multiple
        size={Math.min(Math.max(offered.length, 1), 6)}
        defaultValue={selected.map((base) => base.kb_id)}
      >
        <BaseOptions offered={offered} />
      </select>
      <BaseNames offered={offered} />
    </div>
  );
}

function BaseOptions({ offered }: { offered: LinkedBase[] }) {
  return (
    <>
      {offered.map((base) => (
        <option key={base.kb_id} value={base.kb_id}>
          {base.name}
        </option>
      ))}
    </>
  );
}

function BaseNames({ offered }: { offered: LinkedBase[] }) {
  return (
    <>
      {offered.map((base) => (
        <input
          key={base.kb_id}
          type="hidden"
          name={`cross_repo_kb_name:${base.kb_id}`}
          value={base.name}
        />
      ))}
    </>
  );
}

function RepoOptions({ allRepos }: Pick<SettingsViewProps, "allRepos">) {
  return (
    <>
      {allRepos.map((repo) => (
        <option key={repo.full_name} value={repo.full_name}>
          {repo.full_name}
        </option>
      ))}
    </>
  );
}
