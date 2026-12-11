// A repository's own version of a line below: the floor holds it beside the floor-wide line, under the line's id, for that repository's runs only.
import { definitionSchemas } from "@re-cinq/floor-pipeline/definition-schemas";
import type { Pipeline } from "@re-cinq/floor-pipeline";
import { floorRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import { z } from "zod";
import type { RepoPackOverlay } from "./repo-pack-loader.js";
import type { RepoLinesFloor } from "./sync-repo-lines.js";

/** A line body as the floor reads it, dropping a key it does not know. */
const LINE_BODY = definitionSchemas(z.object).lineBodySchema;

/** The overlay without the repository's versions of lines the floor holds no floor-wide version of: the floor would refuse to put them, so each is refused like a file and the rest of the folder is applied. */
export async function withFloorWideLines(
  floor: RepoLinesFloor,
  overlay: RepoPackOverlay,
): Promise<RepoPackOverlay> {
  const held = await Promise.all(
    overlay.replacingLineIds.map((id) => floor.lines.get(id)),
  );
  const missing = overlay.replacingLineIds.filter(
    (_, index) => held[index] === null,
  );

  return withoutLines(overlay, missing);
}

function withoutLines(
  overlay: RepoPackOverlay,
  missing: readonly string[],
): RepoPackOverlay {
  const kept = (id: string) => !missing.includes(id);

  return {
    ...overlay,
    pipelines: overlay.pipelines.filter((pipeline) =>
      kept(pipeline.line?.id ?? ""),
    ),
    lineIds: overlay.lineIds.filter(kept),
    replacingLineIds: overlay.replacingLineIds.filter(kept),
    refused: [...overlay.refused, ...missing.map(noFloorWideRefusal)],
  };
}

function noFloorWideRefusal(line: string) {
  return {
    path: `.lore/lines/${line}/assembly-line.yaml`,
    reason: `the floor holds no floor-wide version of ${line} to replace`,
  };
}

/** A line named like a line below: its stations go to the floor under the repository's ids, its files as blobs, and the line under its own id as the repository's version of it, so the floor-wide line and every other repository's runs stay as they were. */
export async function putOwnVersion(
  floor: RepoLinesFloor,
  repo: string,
  own: { scoped: Pipeline; lineId: string },
): Promise<boolean> {
  const { scoped, lineId } = own;
  const ownVersions = floor.lines.forRepo(floorRepoOf(repo));
  const stations = await floor.importPipeline({
    ...scoped,
    line: undefined,
    files: {},
  });
  const files = await storedFiles(floor, scoped.files);
  const put = await ownVersions.put(
    lineId,
    LINE_BODY.parse({ ...scoped.line?.body, ...files }),
  );

  return put.created || stations.some((station) => station.changed);
}

/** The line's files stored as blobs and named by hash, as the floor's import names them in a line's body; nothing when the line has none. */
async function storedFiles(
  floor: RepoLinesFloor,
  files: Pipeline["files"],
): Promise<{ files?: Record<string, string> }> {
  const stored = await Promise.all(
    Object.entries(files).map(async ([name, bytes]) => {
      const blob = await floor.blobs.put(
        new Uint8Array(bytes),
        "application/octet-stream",
      );

      return [name, blob.hash] as const;
    }),
  );

  return stored.length > 0 ? { files: Object.fromEntries(stored) } : {};
}
