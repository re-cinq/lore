// The runtime contract the generator writes: the JSON Schema of each SDK operation's 2xx answers, keyed `METHOD /path` then status, and the components they reach.

export type JsonSchema = Record<string, unknown>;

export interface Contract {
  answers: Record<string, Record<string, JsonSchema>>;
  components: Record<string, JsonSchema>;
}
