/** The vendor-neutral embedding seam: every embedding call goes through an `EmbeddingProvider` (via the {@link Embeddings} singleton), so a vendor is one adapter and nothing else names it. */
export interface EmbeddingProvider {
  readonly vendor: string;
  readonly model: string;
  /** The stored vector columns are this wide (768 today), so a provider with another width needs a migration and a re-embed of every chunk. */
  readonly dimensions: number;
  /** False when the install gave this provider nothing to call with (an OpenAI-compatible provider with no key): search then runs on keywords by the operator's choice, which is a mode and not a failure. A provider that can only learn it is unusable by trying (Vertex, whose credential comes from the workload's identity) is configured, so its failures still count. */
  readonly configured: boolean;
  /** One vector per text, in input order; null where the provider produced none; a refused call is nulls, not a throw. */
  embed(texts: string[]): Promise<Array<number[] | null>>;
}
