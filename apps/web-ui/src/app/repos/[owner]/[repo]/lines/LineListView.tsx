import { Alert } from "@/components/Alert";
import type { RepoLine } from "@/lib/api/repo-lines";
import StartLineButton from "./StartLineButton";
import styles from "./LineListView.module.scss";

interface LineListViewProps {
  /** `owner/name` */
  repo: string;
  lines: RepoLine[];
}

export default function LineListView({ repo, lines }: LineListViewProps) {
  if (lines.length === 0) {
    return <EmptyLines />;
  }

  return (
    <ul className={styles.list}>
      {lines.map((line) => (
        <LineRow key={line.floor_id} repo={repo} line={line} />
      ))}
    </ul>
  );
}

function EmptyLines() {
  return (
    <div className="spec-card">
      <Alert variant="secondary">
        This repository has no <code>.lore/lines/</code> yet. A folder there
        with an <code>assembly-line.yaml</code> becomes a line of its own, which
        you can start from this page.
      </Alert>
    </div>
  );
}

function LineRow({ repo, line }: { repo: string; line: RepoLine }) {
  return (
    <li className={`spec-card ${styles.line}`}>
      <div>
        <h3 className={styles.name}>{line.name}</h3>
        <p className={`meta ${styles.floorId}`}>{line.floor_id}</p>
      </div>
      <StartLineButton repo={repo} line={line.name} />
    </li>
  );
}
