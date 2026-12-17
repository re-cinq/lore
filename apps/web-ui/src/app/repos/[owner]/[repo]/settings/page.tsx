export const dynamic = "force-dynamic";
import {
  getRepo,
  listAllRepos,
  listLinkableBases,
  reposOrThrow,
  putRepoSettings,
} from "@/lib/api/repos";
import { revalidatePath } from "next/cache";
import { parseSettingsForm, settingsFormError } from "@/lib/settings-form";
import SettingsView, { type RepoSettingsShape } from "./SettingsView";
import type { SaveState } from "./SaveResultBanner";
import {
  markOnboardedAction,
  moveMirrorAction,
  readSecretsAction,
  removeSecretAction,
  saveSecretAction,
} from "./actions";

interface Repo {
  full_name: string;
}

interface RepoSettingsProps {
  params: Promise<{ owner: string; repo: string }>;
}

export default async function RepoSettings(props: RepoSettingsProps) {
  const { owner, repo } = await props.params;
  const fullName = `${owner}/${repo}`;
  const record = await getRepo(fullName);

  if (record.status !== "ok") {
    return <div>Repo not found</div>;
  }
  const { allRepos, allBases } = await linkTargets(fullName);

  return (
    <SettingsView
      fullName={fullName}
      team={record.data.team ?? ""}
      settings={(record.data.settings as RepoSettingsShape | null) ?? {}}
      allRepos={allRepos}
      allBases={allBases}
      saveAction={saveSettings}
      {...boundActions(fullName, record.data)}
    />
  );
}

/** What this repository may link: every onboarded repo, and the Utopia bases, which are none when they cannot be read. */
async function linkTargets(fullName: string) {
  const [repos, linkable] = await Promise.all([
    listAllRepos(),
    listLinkableBases(fullName),
  ]);

  return {
    allRepos: linkCandidates(reposOrThrow(repos).repos, fullName),
    allBases: linkable.status === "ok" ? linkable.data.bases : [],
  };
}

/** The server actions the settings page offers, bound to this repository; marking it onboarded is offered only until it is. */
function boundActions(
  fullName: string,
  repo: { onboarding_pr_merged: boolean },
) {
  return {
    moveMirror: moveMirrorAction.bind(null, fullName),
    secrets: {
      read: readSecretsAction.bind(null, fullName),
      save: saveSecretAction.bind(null, fullName),
      remove: removeSecretAction.bind(null, fullName),
    },
    markOnboarded: repo.onboarding_pr_merged
      ? undefined
      : markOnboardedAction.bind(null, fullName),
  };
}

/** Every other onboarded repo, alphabetised — the candidates for a cross-repo link. */
function linkCandidates(repos: Repo[], fullName: string): Repo[] {
  const others = repos.filter((repo) => repo.full_name !== fullName);

  return others
    .map((repo) => ({ full_name: repo.full_name }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

/** Refuses a form it cannot read before anything is saved. */
async function saveSettings(
  _prev: SaveState,
  formData: FormData,
): Promise<SaveState> {
  "use server";
  const formError = settingsFormError(formData);

  return formError !== null
    ? { saved: false, error: formError }
    : saveReadableSettings(formData);
}

async function saveReadableSettings(formData: FormData): Promise<SaveState> {
  const fullName = formData.get("full_name") as string;
  const updates = parseSettingsForm(formData, await storedSettings(fullName));

  const result = await putRepoSettings(fullName, {
    team: (formData.get("team") as string) || null,
    settings: updates,
  });

  if (result.status !== "ok") {
    return { saved: false, error: refusalMessage(result) };
  }

  await Promise.all(
    (updates.cross_repo_repos as string[]).map((r) => linkBack(fullName, r)),
  );
  revalidatePath(`/repos/${fullName}/settings`);

  return { saved: true };
}

/** What the repository has saved, which the mirror and release fields are compared with. */
async function storedSettings(fullName: string): Promise<RepoSettingsShape> {
  const record = await getRepo(fullName);

  return (record.status === "ok" ? record.data.settings : null) ?? {};
}

function refusalMessage(result: { status: string; message?: string }): string {
  return result.status === "unconfigured"
    ? "Lore API is not configured"
    : (result.message ?? "Save failed — check the Lore API logs");
}

// Bidirectional cross-repo linkage: add this repo to the linked repo's own list.
async function linkBack(fullName: string, linkedRepo: string) {
  const linked = await getRepo(linkedRepo);
  const current = (linked.status === "ok" ? linked.data.settings : null) ?? {};
  const existing = Array.isArray(current.cross_repo_repos)
    ? (current.cross_repo_repos as string[])
    : [];

  await putRepoSettings(linkedRepo, {
    settings: {
      cross_repo: true,
      cross_repo_repos: [...new Set([...existing, fullName])],
    },
  });
}
