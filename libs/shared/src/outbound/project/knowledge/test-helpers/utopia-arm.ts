// The context-assembly arm over a fake Utopia read client: the real Utopia adapter of the knowledge layer, its sources the ones a test's mirror names, so the arm's tests read through the port as production does.

import type { SearchHit } from "../../../../domain/utopia/read-shapes.js";
import type { UtopiaReads } from "../../../utopia/utopia-reads.js";
import type { UtopiaArm } from "../context-assembly-utopia.js";
import type { UtopiaMemoryRead } from "../context-assembly-utopia-memory.js";
import type { KnowledgeHit, KnowledgeKind } from "../knowledge-port.js";
import {
  knowledgeHit,
  utopiaKnowledge,
  type UtopiaSourceLocator,
} from "../knowledge-utopia.js";

export interface MirrorFixture {
  reads: UtopiaReads;
  kbId: string;
  docsSourceId: string;
  coverageSourceId?: string;
  historySourceId?: string;
  memories?: UtopiaMemoryRead;
}

const REPO = "re-cinq/lore";

/** Every kind of the mirror in its one knowledge base; nothing else anywhere. */
export function mirrorLocator(mirror: MirrorFixture): UtopiaSourceLocator {
  const sources = sourcesOf(mirror);

  return async (scope, kind) => {
    const sourceId = "repo" in scope ? sources[kind] : undefined;

    return sourceId ? { kbId: mirror.kbId, sourceId } : null;
  };
}

export function utopiaArmOver(mirror: MirrorFixture): UtopiaArm {
  return {
    layer: utopiaKnowledge(mirror.reads, mirrorLocator(mirror)),
    scope: { repo: REPO },
    held: new Set(Object.keys(sourcesOf(mirror)) as KnowledgeKind[]),
    memories: mirror.memories,
  };
}

/** Utopia's hits as the adapter hands them on, each source named by the kind the map gives it. */
export function asKnowledgeHits(
  hits: SearchHit[],
  kinds: Record<string, KnowledgeKind>,
): KnowledgeHit[] {
  const kindOf = new Map(Object.entries(kinds));

  return hits.map((hit) => knowledgeHit(hit, kindOf));
}

function sourcesOf(
  mirror: MirrorFixture,
): Partial<Record<KnowledgeKind, string>> {
  return {
    docs: mirror.docsSourceId,
    ...(mirror.coverageSourceId ? { coverage: mirror.coverageSourceId } : {}),
    ...(mirror.historySourceId ? { history: mirror.historySourceId } : {}),
  };
}
