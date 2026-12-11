import type { RepoPack } from "@/lib/agents-api";
import styles from "./agents.module.css";

type Sync = NonNullable<RepoPack["sync"]>;

/** The last time Lore applied the repository's .lore folder, and what it refused. */
export default function LastSyncCard({ pack }: { pack: RepoPack | null }) {
  return (
    <div>
      <h3>Last sync of .lore</h3>
      <SyncBody pack={pack} />
    </div>
  );
}

function SyncBody({ pack }: { pack: RepoPack | null }) {
  if (!pack) {
    return <p className={styles.hint}>The last sync could not be read.</p>;
  }

  if (!pack.sync) {
    return (
      <p className={styles.hint}>
        Lore has not applied a .lore folder from this repository yet.
      </p>
    );
  }

  return <SyncDetails sync={pack.sync} />;
}

function SyncDetails({ sync }: { sync: Sync }) {
  return (
    <>
      <p className={styles.hint}>
        <CommitLink commit={sync.commit} url={sync.commit_url} />{" "}
        <AppliedAt appliedAt={sync.applied_at} />
      </p>
      <p className={styles.hint}>
        {`${sync.agents.length} agents, ${sync.skills.length} skills, ${sync.lines.length} lines`}
      </p>
      <SyncError error={sync.error} />
      <RefusedFiles files={sync.refused_files} />
    </>
  );
}

function CommitLink({
  commit,
  url,
}: {
  commit: string | null;
  url: string | null;
}) {
  if (!commit) {
    return <span>no commit</span>;
  }

  return url ? (
    <a href={url}>{commit.slice(0, 7)}</a>
  ) : (
    <span>{commit.slice(0, 7)}</span>
  );
}

function AppliedAt({ appliedAt }: { appliedAt: string | null }) {
  if (!appliedAt) {
    return null;
  }

  return <time dateTime={appliedAt}>{appliedAt}</time>;
}

function SyncError({ error }: { error: string | null }) {
  if (!error) {
    return null;
  }

  return <p role="alert">{`Last sync failed: ${error}`}</p>;
}

function RefusedFiles({ files }: { files: Sync["refused_files"] }) {
  if (files.length === 0) {
    return null;
  }

  return (
    <ul>
      {files.map((file) => (
        <li key={file.path}>
          <RefusedPath path={file.path} url={file.url} /> {file.reason}
        </li>
      ))}
    </ul>
  );
}

function RefusedPath({ path, url }: { path: string; url: string | null }) {
  return url ? <a href={url}>{path}</a> : <span>{path}</span>;
}
