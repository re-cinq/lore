import type { RepoPack } from "@/lib/agents-api";
import styles from "./agents.module.css";

export type AgentSource = RepoPack["agents"][number]["sources"][string];

const layerLabels: Record<AgentSource["layer"], string> = {
  lore: "Lore",
  "organisation-pack": "organisation pack",
  organisation: "organisation",
  repository: "repository",
};

/** Names the layer a value comes from, linking its file when the pack has one. */
export default function SourceMark({
  source,
}: {
  source: AgentSource | undefined;
}) {
  if (!source) {
    return null;
  }

  const label = layerLabels[source.layer];

  return source.file ? (
    <FileLink file={source.file}>{label}</FileLink>
  ) : (
    <span className={styles.sourceMark}>{label}</span>
  );
}

function FileLink({
  file,
  children,
}: {
  file: NonNullable<AgentSource["file"]>;
  children: string;
}) {
  return (
    <a
      className={styles.sourceMark}
      href={file.url}
      title={`${file.path} at ${file.commit.slice(0, 7)}`}
    >
      {children}
    </a>
  );
}
