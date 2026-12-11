import { z } from "zod";
import type {
  AgentLayers,
  Variant,
} from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import type { RepoPackSyncsPort } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-port.js";
import type { PackSyncState } from "@re-cinq/lore-shared";
import {
  RepoPackSyncSchema,
  type RepoPackSync,
} from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import { githubBlobUrl, githubUrls } from "@re-cinq/lore-shared/github-host.js";
import {
  agentValueSources,
  type SourceFile,
  type ValueSource,
} from "./agent-value-sources.js";

export interface RepoPackReadDeps {
  syncs: Pick<RepoPackSyncsPort, "read">;
  layers(repo: string): Promise<AgentLayers[]>;
  shipped(): ReadonlyMap<string, Variant>;
  packSync(): Promise<PackSyncState | null>;
  baseImage(repo: string): Promise<string | null>;
  host: string;
}

export const RepoPackViewSchema = z.object({
  sync: z
    .object({
      commit: z.string().nullable(),
      commit_url: z.string().nullable(),
      applied_at: z.string().nullable(),
      agents: RepoPackSyncSchema.shape.agents,
      skills: z.array(z.string()),
      lines: z.array(z.string()),
      refused_files: z.array(
        z.object({
          path: z.string(),
          reason: z.string(),
          url: z.string().nullable(),
        }),
      ),
      error: z.string().nullable(),
      error_at: z.string().nullable(),
    })
    .nullable(),
  agents: z.array(
    z.object({
      name: z.string(),
      sources: z.record(
        z.string(),
        z.object({
          layer: z.enum([
            "lore",
            "organisation-pack",
            "organisation",
            "repository",
          ]),
          file: z
            .object({
              repo: z.string(),
              path: z.string(),
              commit: z.string(),
              url: z.string(),
            })
            .nullable(),
        }),
      ),
    }),
  ),
});

export type RepoPackView = z.infer<typeof RepoPackViewSchema>;

/** The repository's last `.lore` sync and the layer, with its file, that set each value of its agents. */
export async function readRepoPack(
  deps: RepoPackReadDeps,
  repo: string,
): Promise<RepoPackView> {
  const [row, layers, packSync, baseImage] = await Promise.all([
    deps.syncs.read(repo),
    deps.layers(repo),
    deps.packSync(),
    deps.baseImage(repo),
  ]);
  const inputs = { row, packSync, baseImage, shipped: deps.shipped() };

  return {
    sync: row && syncViewOf(row, deps.host),
    agents: layers.map((layer) => agentViewOf(layer, inputs, deps.host)),
  };
}

interface SourceInputs {
  row: RepoPackSync | null;
  packSync: PackSyncState | null;
  baseImage: string | null;
  shipped: ReadonlyMap<string, Variant>;
}

function agentViewOf(
  { name, settings, variant }: AgentLayers,
  { row, packSync, baseImage, shipped }: SourceInputs,
  host: string,
) {
  const sources = agentValueSources({
    settings,
    variant,
    shipped: shipped.get(name),
    repositoryFile: repositoryFileOf(row, name),
    packFile: packFileOf(packSync, name),
    baseImage,
  });

  return { name, sources: withUrls(sources, host) };
}

function syncViewOf(row: RepoPackSync, host: string) {
  return {
    commit: row.commit,
    commit_url:
      row.commit && `${githubUrls(host).web}/${row.repo}/commit/${row.commit}`,
    applied_at: row.appliedAt?.toISOString() ?? null,
    agents: row.agents,
    skills: row.skills,
    lines: row.lines,
    refused_files: row.refusedFiles.map((file) => ({
      ...file,
      url: row.commit && githubBlobUrl(row.repo, row.commit, file.path, host),
    })),
    error: row.error,
    error_at: row.errorAt?.toISOString() ?? null,
  };
}

function repositoryFileOf(
  row: RepoPackSync | null,
  name: string,
): SourceFile | null {
  const entry = row?.agents.find((agent) => agent.name === name);
  const path = entry?.path;

  return row?.commit && path
    ? { repo: row.repo, path, commit: row.commit }
    : null;
}

function packFileOf(
  packSync: PackSyncState | null,
  name: string,
): SourceFile | null {
  const entry = packSync?.agent_files.find((file) => file.name === name);
  const path = entry?.path;

  return packSync?.commit && path
    ? { repo: packSync.repo, path, commit: packSync.commit }
    : null;
}

function withUrls(sources: Record<string, ValueSource>, host: string) {
  return Object.fromEntries(
    Object.entries(sources).map(([key, { layer, file }]) => [
      key,
      {
        layer,
        file: file && {
          ...file,
          url: githubBlobUrl(file.repo, file.commit, file.path, host),
        },
      },
    ]),
  );
}
