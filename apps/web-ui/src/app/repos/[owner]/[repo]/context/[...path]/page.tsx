export const dynamic = "force-dynamic";
import { getChunksByPath } from "@/lib/api/chunks";
import { getRepoMeta } from "@/lib/github";
import ContextFileView, { type ContextFileChunk } from "../ContextFileView";
import { decodeCatchAllPath } from "@/lib/catch-all-path";

interface RepoContextFileProps {
  params: Promise<{ owner: string; repo: string; path: string[] }>;
}

export default async function RepoContextFile({
  params,
}: RepoContextFileProps) {
  const { owner, repo, path } = await params;
  const fullName = `${owner}/${repo}`;
  const filePath = decodeCatchAllPath(path);
  const group = await readRepoGroup(fullName, filePath);

  return (
    <ContextFileView
      filePath={filePath}
      contextLink={`/repos/${owner}/${repo}/context`}
      groups={[group]}
    />
  );
}

async function readRepoGroup(fullName: string, filePath: string) {
  const [result, meta] = await Promise.all([
    getChunksByPath(filePath, fullName),
    getRepoMeta(fullName),
  ]);
  const chunks = (result.status === "ok"
    ? result.data.chunks
    : []) as unknown as ContextFileChunk[];

  return { repo: fullName, branch: meta?.default_branch, chunks };
}
