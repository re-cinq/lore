import styles from "./RepoHeader.module.css";

/** The dot between two facts of the repository header, hidden from screen readers. */
export default function FactSeparator() {
  return (
    <span className={styles.sep} aria-hidden="true">
      ·
    </span>
  );
}
