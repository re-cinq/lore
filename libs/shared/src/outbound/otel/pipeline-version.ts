/** The floor labels its own series with this many characters of a run's line hash, so a longer or shorter label would match none of them. */
const PIPELINE_VERSION_LENGTH = 12;

/** The floor's `pipeline_version` of a run: the short form of its line hash. */
export function pipelineVersionOf(lineHash: string): string {
  return lineHash.slice(0, PIPELINE_VERSION_LENGTH);
}
