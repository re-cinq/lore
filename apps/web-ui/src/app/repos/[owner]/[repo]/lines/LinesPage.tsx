import { FormError } from "@/components/FormError";
import { listRepoLines } from "@/lib/api/repo-lines";
import type { ApiResult } from "@/lib/api/result";
import LineListView from "./LineListView";

export default async function LinesPage({
  params,
}: {
  params: Promise<{ owner: string; repo: string }>;
}) {
  const { owner, repo } = await params;
  const result = await listRepoLines(`${owner}/${repo}`);

  if (result.status !== "ok") {
    return <FormError message={loadFailureMessage(result)} />;
  }

  return <LineListView repo={`${owner}/${repo}`} lines={result.data.lines} />;
}

// A failed or unconfigured call reads here instead of as the same empty list a repo with no lines would show.
function loadFailureMessage(
  result: Exclude<ApiResult, { status: "ok" }>,
): string {
  return result.status === "unconfigured"
    ? "Lines are unavailable: lore-api isn't configured."
    : `Couldn't load lines: ${result.message}`;
}
