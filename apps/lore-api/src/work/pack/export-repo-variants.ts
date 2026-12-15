import { isDeepStrictEqual } from "node:util";
import { stringify } from "yaml";
import type { AgentDefinitionBody, AgentSettings } from "@re-cinq/floor-client";
import { canonicalRepo } from "@re-cinq/lore-shared/project/agents/agent-variant-entry.js";
import { packPricesOf, packSettingsOf } from "./floor-agent-settings.js";
import { variantOf } from "./repo-agent-variant.js";
import { repoPackOverlay } from "./repo-pack-loader.js";

export interface FloorAgentRow {
  id: string;
  body: AgentDefinitionBody;
}

export interface ExportedFile {
  path: string;
  content: string;
}

export interface RepoVariantFiles {
  /** `owner/name`, lower case: the floor matches a variant to a repository that way. */
  repo: string;
  files: ExportedFile[];
  /** One sentence per agent whose variant no file can hold, led by the agent's name. */
  refused: string[];
}

/** What each repository's variants on the floor are as `.lore/agents/<name>.md` files: the fields a variant sets, and its prompt unless it is the organisation default's. */
export function repoVariantFiles(rows: FloorAgentRow[]): RepoVariantFiles[] {
  const variants = variantsOf(rows);
  const repos = [...new Set(variants.map((entry) => entry.repo))].sort();

  return repos.map((repo) =>
    variants
      .filter((entry) => entry.repo === repo)
      .reduce(
        (held, entry) => withAgent(held, entry.row, entry.variant),
        nothingOf(repo),
      ),
  );
}

function nothingOf(repo: string): RepoVariantFiles {
  return { repo, files: [], refused: [] };
}

function variantsOf(rows: FloorAgentRow[]) {
  return rows
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .flatMap((row) =>
      Object.entries(row.body.variants ?? {}).map(([key, variant]) => ({
        repo: canonicalRepo(key),
        row,
        variant,
      })),
    );
}

function withAgent(
  held: RepoVariantFiles,
  row: FloorAgentRow,
  variant: Partial<AgentSettings>,
): RepoVariantFiles {
  const wanted = overriddenBy(variant, row.body.settings);

  if (Object.keys(wanted).length === 0) {
    return held;
  }
  const file = fileOf(row.id, wanted);
  const problem = problemLoading(file, row, wanted);

  return problem === undefined
    ? { ...held, files: [...held.files, file] }
    : { ...held, refused: [...held.refused, `${row.id}: ${problem}`] };
}

/** The variant without a prompt that only repeats the default's. */
function overriddenBy(
  variant: Partial<AgentSettings>,
  organisationDefault: AgentSettings,
): Partial<AgentSettings> {
  const repeatsPrompt =
    !variant.prompt || variant.prompt === organisationDefault.prompt;

  return Object.fromEntries(
    Object.entries(variant).filter(
      ([key]) => !(key === "prompt" && repeatsPrompt),
    ),
  );
}

function fileOf(name: string, wanted: Partial<AgentSettings>): ExportedFile {
  const frontmatter = Object.fromEntries(
    Object.entries({
      model: wanted.model,
      model_fallback: wanted.modelFallback,
      image: wanted.image,
      timeout_minutes: wanted.timeoutMinutes,
      tags: wanted.tags,
      prices: wanted.prices && packPricesOf(wanted.prices),
      config: wanted.config,
    }).filter(([, value]) => value !== undefined),
  );
  const yaml =
    Object.keys(frontmatter).length > 0 ? stringify(frontmatter) : "";

  return {
    path: `.lore/agents/${name}.md`,
    content: `---\n${yaml.trimEnd()}\n---\n${wanted.prompt ?? ""}`,
  };
}

/** Why the file, read as a repository's pack, would not set the variant it was written from; undefined when it does. */
function problemLoading(
  file: ExportedFile,
  row: FloorAgentRow,
  wanted: Partial<AgentSettings>,
): string | undefined {
  const { agents, refused } = loadedAs(file, row);
  const loaded = agents.get(row.id);

  if (refused.length > 0) {
    return refused.map((refusal) => refusal.reason).join("; ");
  }

  return loaded && isDeepStrictEqual(variantOf(loaded), wanted)
    ? undefined
    : "the file does not load back as the variant it was written from";
}

/** The file read as the repository's whole pack, over the organisation default it overrides. */
function loadedAs(file: ExportedFile, row: FloorAgentRow) {
  return repoPackOverlay({
    files: [{ path: file.path, text: file.content }],
    below: {
      pipelines: [],
      agents: new Map([[row.id, packSettingsOf(row.body.settings)]]),
      skills: new Map(),
    },
    loreValues: {},
  });
}
