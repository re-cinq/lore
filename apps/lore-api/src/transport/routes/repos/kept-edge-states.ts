// The settings page's patch keeps a repository's edge states (`settings.utopia.edge_relations`, specs/utopia-graph-mirror FR22.1) as stored: only `changeEdgeStates` changes them, under the repository's edge-state lock.

/** The `settings` object of a patch of the settings page. */
type PatchedSettings = Record<string, unknown>;

/** A repository's edge states (`utopia.edge_relations`) change only through `changeEdgeStates`, which checks them and waits for the edge writes running (specs/utopia-graph-mirror FR22.1): the settings page's patch leaves them as stored, as it leaves a loop's switch, so a patch that names them has them taken out. */
export function withoutEdgeStates(settings: PatchedSettings): PatchedSettings {
  if (typeof settings.utopia !== "object" || settings.utopia === null) {
    return settings;
  }
  const { edge_relations: _kept, ...utopia } = settings.utopia as Record<
    string,
    unknown
  >;

  return { ...settings, utopia };
}

/** The merged settings with the stored edge states put back into a `utopia` block the patch replaced, even one it sent as null or as no object. */
export function keptEdgeStates(
  merged: string,
  settings: PatchedSettings,
): string {
  if (!("utopia" in settings)) {
    return merged;
  }
  const block = `(${merged})->'utopia'`;
  const utopia = `CASE WHEN jsonb_typeof(${block}) = 'object' THEN ${block} ELSE '{}'::jsonb END`;

  return `CASE WHEN ${STORED_EDGE_STATES} IS NULL THEN ${merged}
    ELSE jsonb_set(${merged}, '{utopia}', ${utopia} || jsonb_build_object('edge_relations', ${STORED_EDGE_STATES})) END`;
}

const STORED_EDGE_STATES = "settings->'utopia'->'edge_relations'";
