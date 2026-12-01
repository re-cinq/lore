export const dynamic = "force-dynamic";
import Link from "next/link";
import { getRepoMeta } from "@/lib/github";
import { fetchTraceDocument, fetchTraceSource } from "@/lib/trace-api";
import { toStatementInfo } from "@/lib/trace-statement-info";
import { parseSpecStatus, type SpecStatusInfo } from "@/lib/spec-status";
import SpecStatusPill from "@/components/SpecStatusPill";
import SpecDocument from "./SpecDocument";
import type { StatementInfo } from "../SpecDetails";
import styles from "./page.module.scss";
import { decodeCatchAllPath } from "@/lib/catch-all-path";

interface RepoSpecDetailProps {
  params: Promise<{ owner: string; repo: string; path: string[] }>;
}

export default async function RepoSpecDetail({ params }: RepoSpecDetailProps) {
  const { owner, repo, path } = await params;
  const fullName = `${owner}/${repo}`;
  const filePath = decodeCatchAllPath(path);
  const spec = await readSpec(fullName, filePath);

  return (
    <div>
      <SpecBreadcrumb
        href={`/repos/${owner}/${repo}/specs`}
        status={spec.status}
      />
      <SpecBody repo={fullName} filePath={filePath} {...spec} />
    </div>
  );
}

/** The spec as the GRAPH holds it, plus the repository's default branch so inline links resolve on GitHub. */
async function readSpec(fullName: string, filePath: string) {
  const [source, doc, meta] = await Promise.all([
    fetchTraceSource(fullName, filePath),
    fetchTraceDocument(fullName, filePath),
    getRepoMeta(fullName),
  ]);

  return {
    source,
    statements: doc ? toStatementInfo(doc.statements) : [],
    status: source ? parseSpecStatus(source) : null,
    branch: meta?.default_branch,
  };
}

interface SpecBreadcrumbProps {
  href: string;
  status: SpecStatusInfo | null;
}

function SpecBreadcrumb({ href, status }: SpecBreadcrumbProps) {
  return (
    <p className={`meta ${styles.breadcrumb}`}>
      <Link href={href}>← Specs</Link>
      {status && <SpecStatusPill status={status} />}
    </p>
  );
}

interface SpecBodyProps {
  repo: string;
  branch?: string;
  source: string | null;
  statements: StatementInfo[];
  filePath: string;
}

function SpecBody(props: SpecBodyProps) {
  if (!props.source) {
    return <EmptyGraphData filePath={props.filePath} />;
  }

  return (
    <SpecDocument
      repo={props.repo}
      branch={props.branch}
      content={props.source}
      statements={props.statements}
    />
  );
}

/** Why this spec is blank, and how to fix it. Almost always means the graph has not been projected yet rather than that the file is missing, so the note names the steps rather than reporting a 404. */
function EmptyGraphData({ filePath }: { filePath: string }) {
  return (
    <p className="muted">
      No graph data for <code>{filePath}</code>. Build the graph from the{" "}
      <strong>Graph</strong> tab and run the <code>ingest-*</code> tasks, then
      refresh.
    </p>
  );
}
