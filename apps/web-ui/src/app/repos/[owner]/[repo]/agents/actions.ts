"use server";

import { revalidatePath } from "next/cache";
import { putRepoSettings } from "@/lib/api/repos";
import { enforceOk } from "@/lib/api/result";

/** Saves or clears the repo-level base execution image through repo settings and refreshes the Agents and Settings tabs. */
export async function saveBaseImageAction(
  repo: string,
  formData: FormData,
): Promise<void> {
  const raw = ((formData.get("base_image") as string) || "").trim();

  enforceOk(
    "save base image",
    await putRepoSettings(repo, { settings: { base_image: raw || null } }),
  );
  revalidatePath(`/repos/${repo}/agents`);
  revalidatePath(`/repos/${repo}/settings`);
}
