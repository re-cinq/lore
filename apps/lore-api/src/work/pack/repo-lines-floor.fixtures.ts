import { isDeepStrictEqual } from "node:util";
import {
  FloorProblem,
  type AgentDefinitionBody,
  type DefinitionApi,
  type DefinitionRowView,
  type LineBody,
  type PutResult,
  type RepoLinesApi,
  type StationBody,
} from "@re-cinq/floor-client";
import type { Pipeline, Put } from "@re-cinq/floor-pipeline";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { InMemoryFloorRuns } from "@re-cinq/lore-shared/project/runs/runs-memory.js";
import type { RepoLinesFloor } from "./sync-repo-lines.js";

interface Held<Body> {
  versions: Body[];
  archived: boolean;
}

/** A station the floor holds beside the ones lines declare. */
export const POST_COMMENT_STATION: StationBody = {
  kind: "service",
  outcomes: [],
  needs: [],
  produces: [],
};

/** A floor collection that keeps every version: archiving only hides the latest one, as the floor does. */
export class VersionedDefinitions<Body> implements Pick<
  DefinitionApi<Body>,
  "list" | "get" | "versions" | "put" | "archive"
> {
  private readonly held = new Map<string, Held<Body>>();
  private archiveFailure: Error | null = null;

  constructor(private readonly kind: string) {}

  /** Makes every archive fail with the error until it is given null: a floor that refuses for open runs. */
  failArchivesWith(error: Error | null): void {
    this.archiveFailure = error;
  }

  async list(): Promise<DefinitionRowView<Body>[]> {
    return [...this.held.keys()].flatMap((id) => this.rowOf(id) ?? []);
  }

  async get(id: string): Promise<DefinitionRowView<Body> | null> {
    return this.rowOf(id);
  }

  async versions(id: string): Promise<DefinitionRowView<Body>[]> {
    return (this.held.get(id)?.versions ?? []).map((body, index) =>
      this.view(id, index, body),
    );
  }

  async put(id: string, body: Body): Promise<PutResult> {
    const held = this.held.get(id) ?? { versions: [], archived: false };
    const latest = held.versions.at(-1);
    const created =
      held.archived || latest === undefined || !isDeepStrictEqual(latest, body);
    const versions = created ? [...held.versions, body] : held.versions;

    this.held.set(id, { versions, archived: false });

    return { hash: `v${versions.length}`, created };
  }

  async archive(id: string): Promise<void> {
    const held = this.held.get(id);

    if (this.archiveFailure) {
      throw this.archiveFailure;
    }

    if (held) {
      this.held.set(id, { ...held, archived: true });
    }
  }

  /** Ids the floor serves: archived ones are not among them. */
  ids(): string[] {
    return [...this.held]
      .filter(([, held]) => !held.archived)
      .map(([id]) => id);
  }

  private rowOf(id: string): DefinitionRowView<Body> | null {
    const held = this.held.get(id);
    const latest = held?.versions.at(-1);

    return held && !held.archived && latest !== undefined
      ? this.view(id, held.versions.length - 1, latest)
      : null;
  }

  private view(id: string, index: number, body: Body): DefinitionRowView<Body> {
    return {
      kind: this.kind,
      id,
      hash: `v${index + 1}`,
      body: structuredClone(body),
      archivedAt: null,
      createdBy: null,
      createdAt: "2026-12-11T00:00:00Z",
    };
  }
}

/** The floor's lines, with each repository's own versions beside them: a repository's version is held as `<line>@<repository>`, and the floor refuses one for a line with no floor-wide version. */
export class FloorLines extends VersionedDefinitions<LineBody> {
  /** Every repository's own versions of lines. */
  readonly repoVersions = new VersionedDefinitions<LineBody>("assembly_line");

  forRepo(repo: string): RepoLinesApi {
    const idOf = (lineId: string) => `${lineId}@${repo.toLowerCase()}`;

    return {
      get: (lineId) => this.repoVersions.get(idOf(lineId)),
      versions: (lineId) => this.repoVersions.versions(idOf(lineId)),
      put: async (lineId, body) => {
        enforceTrue(
          await this.get(lineId),
          (detail) => noFloorWideProblem(lineId, repo, detail),
          `line "${lineId}" has no floor-wide version, so it cannot have one for "${repo}"`,
        );

        return this.repoVersions.put(idOf(lineId), body);
      },
      archive: (lineId) => this.repoVersions.archive(idOf(lineId)),
    };
  }
}

function noFloorWideProblem(
  lineId: string,
  repo: string,
  detail: string,
): FloorProblem {
  return new FloorProblem(
    { type: "about:blank", title: "Conflict", status: 409, detail },
    { method: "PUT", path: `/assembly-lines/${lineId}/repos/${repo}` },
  );
}

/** The 409 the floor answers an archive with while runs of the line are open. */
export function openRunsProblem(id: string): FloorProblem {
  return new FloorProblem(
    {
      type: "about:blank",
      title: "Conflict",
      status: 409,
      detail: `${id} has open runs`,
    },
    { method: "DELETE", path: `/assembly-lines/${id}` },
  );
}

/** An in-memory floor for a repository's lines: the behavioural spec of the ports the sync is given. `importPipeline` puts what a pipeline holds, an unchanged body as no new version. */
export class FakeRepoLinesFloor implements RepoLinesFloor {
  readonly lines = new FloorLines("assembly_line");
  readonly stations = new VersionedDefinitions<StationBody>("station");
  readonly agentDefinitions = new VersionedDefinitions<AgentDefinitionBody>(
    "agent_definition",
  );
  private readonly floorBlobs = new InMemoryFloorRuns();

  /** Keeps bytes by their sha256, as the floor answers a blob it already holds with the same hash. */
  readonly blobs: RepoLinesFloor["blobs"] = this.floorBlobs.blobs;

  /** The text of the blob the floor holds under the hash, if it holds one. */
  blobText(hash: string | undefined): string | undefined {
    const bytes =
      hash === undefined ? undefined : this.floorBlobs.stored.get(hash);

    return bytes && Buffer.from(bytes).toString("utf8");
  }

  /** Every repository's own versions of lines. */
  get repoLines(): VersionedDefinitions<LineBody> {
    return this.lines.repoVersions;
  }

  async importPipeline(pipeline: Pipeline): Promise<Put[]> {
    return [
      ...(await this.putStations(pipeline)),
      ...(await this.putLine(pipeline)),
    ];
  }

  private putStations(pipeline: Pipeline): Promise<Put[]> {
    return Promise.all(
      pipeline.stations.map(async ({ id, body }) =>
        putOf(
          "stations",
          id,
          await this.stations.put(id, body as unknown as StationBody),
        ),
      ),
    );
  }

  private async putLine({ line }: Pipeline): Promise<Put[]> {
    return line
      ? [
          putOf(
            "assembly-lines",
            line.id,
            await this.lines.put(line.id, line.body as unknown as LineBody),
          ),
        ]
      : [];
  }
}

function putOf(kind: string, id: string, put: PutResult): Put {
  return { kind, id, changed: put.created };
}
