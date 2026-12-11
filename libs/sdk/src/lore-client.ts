// The client: one Lore, one token, its organization's views, and a repository's views through `project` (specs/lore-sdk FR-010 to FR-013).

import { enforceTrue, loreError } from "./lore-error.js";
import { LoreHttp } from "./lore-http.js";
import { orgViews, type OrgViews } from "./org-views.js";
import { projectViews, type ProjectViews } from "./project-views.js";

export interface LoreClientOptions {
  /** Where lore-api answers, `https://lore.example.com`. */
  url: string;
  /** A scoped API token from `/api/tokens`; an empty one sends no Authorization header, for a local Lore that asks for none. */
  token: string;
  /** How long a call waits for an answer before it rejects with `unreachable`; 30 seconds when not named. */
  timeoutMs?: number;
  /** The fetch every call goes through; the global one when not named. */
  fetch?: typeof fetch;
}

type Environment = Record<string, string | undefined>;

export class LoreClient {
  readonly projects: OrgViews["projects"];
  readonly issues: OrgViews["issues"];
  readonly memory: OrgViews["memory"];
  readonly episodes: OrgViews["episodes"];
  readonly runs: OrgViews["runs"];
  readonly blobs: OrgViews["blobs"];
  readonly lines: OrgViews["lines"];
  readonly #http: LoreHttp;

  constructor(options: LoreClientOptions) {
    this.#http = new LoreHttp(options);
    const org = orgViews(this.#http);

    this.projects = org.projects;
    this.issues = org.issues;
    this.memory = org.memory;
    this.episodes = org.episodes;
    this.runs = org.runs;
    this.blobs = org.blobs;
    this.lines = org.lines;
  }

  /** A client for the Lore `LORE_API_URL` names, with the token `LORE_TOKEN` holds; the only place the SDK reads the environment. */
  static fromEnv(environment: Environment = process.env): LoreClient {
    return new LoreClient({
      url: required(environment, "LORE_API_URL"),
      token: required(environment, "LORE_TOKEN"),
    });
  }

  /** The views of one repository, named `owner/name`. */
  project(repo: string): ProjectViews {
    return projectViews(this.#http, repo);
  }
}

function required(environment: Environment, name: string): string {
  const value = environment[name];

  enforceTrue(
    value,
    loreError("not_configured"),
    `LoreClient.fromEnv: ${name} is not set`,
  );

  return value;
}
