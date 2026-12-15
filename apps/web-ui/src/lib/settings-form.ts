import type { components } from "@/lib/api/schema";
import { parseDigestBlock } from "./settings-digest";
import { parsePublicMirror } from "./settings-mirror";
import { parseReleasePatch } from "./settings-release";

type StoredSettings = NonNullable<components["schemas"]["Repo"]["settings"]>;

/** `stored` is what the repository saved now: the mirror and release fields send only what differs from it. */
export function parseSettingsForm(
  formData: FormData,
  stored: StoredSettings = {},
) {
  const updates = settingsFields(formData, stored);
  const trustLevel = formData.get("trust_level") as string;

  if (trustLevel) {
    updates.trust = { level: trustLevel, auto_promote_threshold: 3 };
  }

  return withoutUndefined(updates);
}

function settingsFields(
  formData: FormData,
  stored: StoredSettings,
): Record<string, unknown> {
  const selectedRepos = formData.getAll("cross_repo_repos") as string[];
  const linkedBases = linkedBasesOf(formData);

  return {
    cross_repo: selectedRepos.length > 0 || linkedBases.length > 0,
    cross_repo_repos: selectedRepos,
    cross_repo_kbs: linkedBases,
    slack_channel_id: optionalText(formData, "slack_channel_id"),
    dispatch_label: optionalText(formData, "dispatch_label"),
    digest: parseDigestBlock(formData),
    auto_merge: minAgeBlock(formData),
    implementation_loop: implementationLoopBlock(formData),
    base_image: baseImageField(formData),
    public_mirror: parsePublicMirror(formData, stored.public_mirror),
    release: parseReleasePatch(formData, stored.release),
  };
}

/** The Utopia bases picked for cross-repo context, each with the name the form carried beside it (the id when it carried none). */
function linkedBasesOf(formData: FormData): { kb_id: string; name: string }[] {
  return (formData.getAll("cross_repo_kbs") as string[]).map((kbId) => ({
    kb_id: kbId,
    name: (formData.get(`cross_repo_kb_name:${kbId}`) as string | null) || kbId,
  }));
}

/** A chosen base image sets the key, an empty selection clears it to null, and a form without the control leaves it undefined. */
function baseImageField(formData: FormData): string | null | undefined {
  if (!formData.has("base_image")) {
    return undefined;
  }

  return ((formData.get("base_image") as string) || "").trim() || null;
}

/** The auto-merge loop's one setting; a blank or not-whole number of hours leaves the stored one alone. The loop's on/off switch lives on the Loops tab, and lore-api merges this block into the stored one. */
function minAgeBlock(
  formData: FormData,
): { min_age_hours: number } | undefined {
  const raw = (
    (formData.get("auto_merge_min_age_hours") as string) || ""
  ).trim();
  const hours = Number(raw);
  const wholeHours = Number.isInteger(hours) && hours >= 0;

  return raw !== "" && wholeHours ? { min_age_hours: hours } : undefined;
}

/** The implementation loop's done check, a checkbox, so an unticked box is an absent field and means false, and how many tickets it works at once, left out when blank so the stored one stays; lore-api refuses a number outside 1 to 5. The loop's on/off switch lives on the Loops tab, and lore-api merges this block into the stored one. */
function implementationLoopBlock(formData: FormData): {
  done_check: boolean;
  max_parallel?: number;
  max_open_prs?: number | null;
} {
  const raw = (
    (formData.get("implementation_loop_max_parallel") as string) || ""
  ).trim();
  const maxParallel = Number(raw);

  return {
    done_check: formData.get("implementation_loop_done_check") === "on",
    ...(raw !== "" && !Number.isNaN(maxParallel)
      ? { max_parallel: maxParallel }
      : {}),
    ...maxOpenPrsField(formData),
  };
}

const MAX_OPEN_PRS_FIELD = "implementation_loop_max_open_prs";

/** The cap on open ticket pull requests: a blank field sends null, the default of 20, a whole number is sent as typed for lore-api to refuse outside 1 to 100, and a form without the field, or with text that is no whole number, sends nothing, so a typo never clears the stored limit. */
function maxOpenPrsField(formData: FormData): { max_open_prs?: number | null } {
  const raw = maxOpenPrsText(formData);

  if (raw === null) {
    return {};
  }

  if (raw === "") {
    return { max_open_prs: null };
  }

  return Number.isInteger(Number(raw)) ? { max_open_prs: Number(raw) } : {};
}

function maxOpenPrsText(formData: FormData): string | null {
  return formData.has(MAX_OPEN_PRS_FIELD)
    ? String(formData.get(MAX_OPEN_PRS_FIELD)).trim()
    : null;
}

/** Why the form cannot be saved as typed, or null: the open pull request cap holds text that is no whole number. */
export function settingsFormError(formData: FormData): string | null {
  const raw = maxOpenPrsText(formData);
  const unreadable =
    raw !== null && raw !== "" && !Number.isInteger(Number(raw));

  return unreadable
    ? "Implementation loop: ticket pull requests open at once must be a whole number from 1 to 100, or empty for the default of 20"
    : null;
}

/** A text field, or undefined when blank — the caller drops undefined rather than writing an empty string. */
function optionalText(formData: FormData, name: string): string | undefined {
  return ((formData.get(name) as string) || "").trim() || undefined;
}

/** Drop the keys that came back undefined, so a blank field leaves the stored value alone. */
function withoutUndefined(
  updates: Record<string, unknown>,
): Record<string, unknown> {
  for (const key of Object.keys(updates)) {
    if (updates[key] === undefined) {
      delete updates[key];
    }
  }

  return updates;
}
