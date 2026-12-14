// The calls a service makes to move a relation of a knowledge base between statement items and edge sets (re-cinq/utopia RC-072), under a personal token: the phrases bound to a relation, the decision that unbinds or binds one, what the base still has queued, and a relation's facts counted by what wrote them.

import { z } from "zod";
import {
  ontologyTypeOf,
  parseOntology,
} from "../../domain/utopia/read-shapes.js";
import { enforceTrue } from "../../lib/enforce.js";
import type { SessionCall } from "./utopia-source-requests.js";

/** One phrase signature's judgment: the id its decision takes, and what it stands bound as. */
export interface PhraseBinding {
  id: string;
  phrase: string;
  direction: string | null;
  marks: string | null;
  /** The key of the property the signature stands bound to now; null when it is bound to none. */
  property: string | null;
}

/** Where a phrase is to bind; no property unbinds it. */
export interface PhraseDecision {
  property?: string;
  direction?: string;
  marks?: string;
}

export type FactOrigin = "statement" | "edge_set";

export interface MoveCalls {
  /** Every phrase signature bound to the relation now, read page by page. */
  phrasesBoundTo(kbId: string, property: string): Promise<PhraseBinding[]>;
  /** Every signature of one phrase, bound or not, read page by page: how a signature is found again after it was unbound. */
  phrasesNamed(kbId: string, phrase: string): Promise<PhraseBinding[]>;
  /** Needs a token with `write` scope whose owner is an Editor of the base; Utopia refuses a binding to a relation an edge set holds with 422 `relation_written_as_edges`. */
  decidePhrase(
    kbId: string,
    bindingId: string,
    decision: PhraseDecision,
  ): Promise<void>;
  /** The base's own jobs that are queued and due, queued for later, or running, together. */
  pendingJobs(kbId: string): Promise<number>;
  /** The relation's live facts a statement is projected into, or an edge set holds. */
  relationFactCount(
    kbId: string,
    relation: string,
    origin: FactOrigin,
  ): Promise<number>;
}

const bindingsSchema = z.object({
  bindings: z.array(
    z.object({
      id: z.string(),
      phrase: z.string(),
      direction: z.string().nullable(),
      marks: z.string().nullable(),
      property: z.string().nullable(),
    }),
  ),
  total: z.number(),
});

const queueSchema = z.object({
  queued: z.number(),
  scheduled: z.number(),
  running: z.number(),
});

const factsSchema = z.object({ total: z.number() });

const PAGE = 500;

/** The ontology listing counts the base's facts, so one client asks it once for a relation and keeps the type's id. */
type TypeIds = Map<string, Promise<string>>;

export function moveCallsOf(call: SessionCall): MoveCalls {
  const types: TypeIds = new Map();

  return {
    phrasesBoundTo: (kbId, property) => phrases(call, kbId, { property }),
    phrasesNamed: (kbId, phrase) => phrases(call, kbId, { phrase }),
    decidePhrase: (kbId, bindingId, decision) =>
      decidePhrase(
        call,
        `/kbs/${kbId}/review/alignment/phrases/${bindingId}`,
        decision,
      ),
    pendingJobs: (kbId) => pendingJobs(call, kbId),
    relationFactCount: (kbId, relation, origin) =>
      relationFactCount(call, types, { kbId, relation, origin }),
  };
}

type PhraseFilter = { property: string } | { phrase: string };

async function phrases(
  call: SessionCall,
  kbId: string,
  filter: PhraseFilter,
): Promise<PhraseBinding[]> {
  const found: PhraseBinding[] = [];

  for (let total = 1; found.length < total;) {
    const page = await phrasePage(call, pageOf(kbId, filter, found.length));

    enforceTrue(
      page.bindings.length > 0 || page.total === found.length,
      Error,
      `Utopia listed ${found.length} of ${page.total} phrases of ${Object.values(filter).join()}`,
    );
    found.push(...page.bindings);
    total = page.total;
  }

  return found;
}

async function phrasePage(call: SessionCall, path: string) {
  return bindingsSchema.parse(await get(call, path));
}

function pageOf(kbId: string, filter: PhraseFilter, offset: number): string {
  const query = new URLSearchParams({
    ...filter,
    limit: String(PAGE),
    offset: String(offset),
  });

  return `/kbs/${kbId}/review/alignment/phrases?${query.toString()}`;
}

async function decidePhrase(
  { request, bearer }: SessionCall,
  path: string,
  decision: PhraseDecision,
): Promise<void> {
  await request(path, { token: bearer, json: decision });
}

async function pendingJobs(call: SessionCall, kbId: string): Promise<number> {
  const { queued, scheduled, running } = queueSchema.parse(
    await get(call, `/kbs/${kbId}/jobs/queue`),
  );

  return queued + scheduled + running;
}

interface FactCount {
  kbId: string;
  relation: string;
  origin: FactOrigin;
}

async function relationFactCount(
  call: SessionCall,
  types: TypeIds,
  { kbId, relation, origin }: FactCount,
): Promise<number> {
  const typeId = await typeIdOf(call, types, { kbId, relation });
  const facts = await get(
    call,
    `/kbs/${kbId}/ontology/relation-types/${typeId}/facts?origin=${origin}&per=1`,
  );

  return factsSchema.parse(facts).total;
}

/** A lookup that failed is asked again by the next count. */
function typeIdOf(
  call: SessionCall,
  types: TypeIds,
  { kbId, relation }: Pick<FactCount, "kbId" | "relation">,
): Promise<string> {
  const key = `${kbId}/${relation}`;
  const known = types.get(key);

  if (known) {
    return known;
  }
  const asked = relationTypeId(call, kbId, relation);

  types.set(key, asked);
  asked.catch(() => types.delete(key));

  return asked;
}

/** The relation is found by its key in the base's ontology, as the graph reads find a type. */
async function relationTypeId(
  call: SessionCall,
  kbId: string,
  relation: string,
): Promise<string> {
  const ontology = parseOntology(await get(call, `/kbs/${kbId}/ontology`));
  const type = ontologyTypeOf(ontology.relationTypes, relation);

  enforceTrue(type, Error, `the knowledge base has no relation ${relation}`);

  return type!.id;
}

function get({ request, bearer }: SessionCall, path: string): Promise<unknown> {
  return request<unknown>(path, { token: bearer, method: "GET" });
}
