import type { AgentDefinition, AgentDefsReadPort } from "./agent-defs-port.js";

export interface RepoSettingsReader {
  rawSettings(repo: string): Promise<Record<string, unknown> | null>;
}

/** The repository's base image setting, null when it has none. */
export function baseImageOf(
  raw: Record<string, unknown> | null | undefined,
): string | null {
  const value = raw?.base_image;

  return typeof value === "string" && value.length > 0 ? value : null;
}

/** project.agentDefs — repo-bound Agent *definitions* (config): resolve/list field-merge project → org. */
export class AgentDefs {
  constructor(
    protected readonly repo: string,
    private readonly defs: AgentDefsReadPort,
    private readonly settings?: RepoSettingsReader,
  ) {}

  private async baseImage(): Promise<string | null> {
    if (!this.settings) {
      return null;
    }

    return baseImageOf(await this.settings.rawSettings(this.repo));
  }

  /** The effective definition for a task type (project → org → yaml), or null. */
  async resolve(name: string): Promise<AgentDefinition | null> {
    return this.defs.resolve(this.repo, name, await this.baseImage());
  }

  /** Every effective definition for this repo. */
  async list(): Promise<AgentDefinition[]> {
    return this.defs.list(this.repo, await this.baseImage());
  }
}
