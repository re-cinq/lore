import type { ReactNode } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import { githubHost, githubUrls } from "@/lib/github-host";
import type { RepoRecord } from "@/lib/api/repos";
import type { RepoReadme } from "@/lib/github";
import ReadmeLead from "./ReadmeLead";
import FactSeparator from "./FactSeparator";
import WebhookFact from "./WebhookFact";
import OnboardingChecks, {
  type OnboardingValidation,
} from "./OnboardingChecks";
import { freshnessIndicator, ingestAge } from "./repo-freshness";
import styles from "./RepoHeader.module.css";

export interface RepoHeaderProps {
  owner: string;
  repo: string;
  /** The GitHub description, when GitHub answered. */
  description?: string | null;
  /** Lore's record of the repo; null when lore-api could not be read. */
  record: Pick<RepoRecord, "team" | "onboarded_at" | "last_ingested_at"> | null;
  /** The GitHub host the link opens on; the install's own when left out. */
  host?: string;
  /** The public repository this one is published to (`owner/name`), when it has one. */
  publicMirror?: string | null;
  /** When GitHub last sent a webhook for the repo; null for never, undefined when the page does not know (no fact shown). */
  lastWebhookAt?: string | null;
  /** The moment the webhook age is measured against; the current time when left out. */
  now?: Date;
  /** The check after the onboarding pull request merged; absent before one ran. */
  onboardingValidation?: OnboardingValidation | null;
  /** The README, whose first paragraph sits under the tagline; null when GitHub has none or could not be read. */
  readme?: RepoReadme | null;
}

/** The header every repo tab shares: where the reader is, the repo's name, and how its context stands. */
export default function RepoHeader(props: RepoHeaderProps) {
  const { owner, repo, description, record, host = githubHost() } = props;
  const githubHref = `${githubUrls(host).web}/${owner}/${repo}`;

  return (
    <header className={styles.header}>
      <Crumbs owner={owner} repo={repo} />
      <h1 className={styles.title}>{repo}</h1>
      <RepoFacts
        githubHref={githubHref}
        record={record}
        mirrorChip={<MirrorChip host={host} name={props.publicMirror} />}
        webhookFact={<WebhookChip {...props} githubHref={githubHref} />}
      />
      {props.onboardingValidation && (
        <OnboardingChecks validation={props.onboardingValidation} />
      )}
      <About description={description} readme={props.readme} />
    </header>
  );
}

/** The tagline and, under it, the README's first paragraph; either is left out when there is none. */
function About({
  description,
  readme,
}: Pick<RepoHeaderProps, "description" | "readme">) {
  return (
    <>
      {description && <p className={styles.desc}>{description}</p>}
      {readme && <ReadmeLead {...readme} />}
    </>
  );
}

/** The webhook fact, shown only when the page knows when GitHub last sent one. */
function WebhookChip(props: RepoHeaderProps & { githubHref: string }) {
  if (props.lastWebhookAt === undefined) {
    return null;
  }

  return (
    <WebhookFact
      lastWebhookAt={props.lastWebhookAt}
      deliveriesHref={`${props.githubHref}/settings/hooks`}
      now={props.now ?? new Date()}
    />
  );
}

function Crumbs({ owner, repo }: { owner: string; repo: string }) {
  return (
    <nav className={styles.crumbs} aria-label="Breadcrumb">
      <Link href="/">Repositories</Link>
      <span aria-hidden="true">/</span>
      <span className={styles.crumbHere}>
        {owner}/{repo}
      </span>
    </nav>
  );
}

interface RepoFactsProps {
  githubHref: string;
  record: RepoHeaderProps["record"];
  mirrorChip: ReactNode;
  webhookFact: ReactNode;
}

/** Team, onboarding date, ingest freshness and the GitHub link, on one wrapping line. */
function RepoFacts(props: RepoFactsProps) {
  const { githubHref, record, mirrorChip, webhookFact } = props;

  return (
    <div className={styles.facts}>
      {record?.team && <span className={styles.team}>{record.team}</span>}
      {mirrorChip}
      {record && <RecordFacts record={record} />}
      {webhookFact}
      <a
        href={githubHref}
        target="_blank"
        rel="noreferrer"
        className={styles.github}
      >
        GitHub <Icon name="external" size={12} inline />
      </a>
    </div>
  );
}

/** The public repository this one is published to, as a link on the configured host; nothing without a mirror. */
function MirrorChip(props: { host: string; name: string | null | undefined }) {
  if (!props.name) {
    return null;
  }

  return (
    <a
      href={`${githubUrls(props.host).web}/${props.name}`}
      target="_blank"
      rel="noreferrer"
      className={styles.mirror}
    >
      public: {props.name}
    </a>
  );
}

function RecordFacts({
  record,
}: {
  record: NonNullable<RepoHeaderProps["record"]>;
}) {
  return (
    <>
      <span>
        Onboarded {new Date(record.onboarded_at).toLocaleDateString()}
      </span>
      <FactSeparator />
      <IngestFact lastIngestedAt={record.last_ingested_at} />
      <FactSeparator />
    </>
  );
}

/** The ingest age behind the shared freshness dot. */
function IngestFact({ lastIngestedAt }: { lastIngestedAt: string | null }) {
  const fresh = freshnessIndicator(lastIngestedAt);

  return (
    <span className={styles.fresh} title={fresh.label}>
      <span
        className={styles.dot}
        style={{ ["--dot-color" as string]: fresh.color }}
      />
      Ingested {ingestAge(lastIngestedAt)}
    </span>
  );
}
