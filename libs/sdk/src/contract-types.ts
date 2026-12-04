// The runtime contract the generator writes, keyed `METHOD /path`: the JSON Schema of each SDK operation's 2xx answers by status, the scope its token needs (null when the route asks for none), the schema of the JSON body it takes (null when it takes none), and the components they reach.

export type JsonSchema = Record<string, unknown>;

export interface Contract {
  answers: Record<string, Record<string, JsonSchema>>;
  scopes: Record<string, string | null>;
  requests: Record<string, JsonSchema | null>;
  components: Record<string, JsonSchema>;
}
