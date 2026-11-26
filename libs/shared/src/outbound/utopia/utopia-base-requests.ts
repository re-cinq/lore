// A person's calls on a knowledge base itself, under their session: its visibility and its member list.

import type {
  KnowledgeBase,
  KnowledgeBaseMember,
  KnowledgeBaseVisibility,
  UtopiaSession,
} from "./utopia-client.js";
import type { SessionCall } from "./utopia-source-requests.js";

type BaseCalls = Pick<
  UtopiaSession,
  "restrictKnowledgeBase" | "openKnowledgeBase" | "listKnowledgeBaseMembers"
>;

export function baseCallsOf(call: SessionCall): BaseCalls {
  return {
    restrictKnowledgeBase: (kbId) => setVisibility(call, kbId, "restricted"),
    openKnowledgeBase: (kbId) => setVisibility(call, kbId, "open"),
    listKnowledgeBaseMembers: (kbId) => listKnowledgeBaseMembers(call, kbId),
  };
}

function setVisibility(
  { request, bearer }: SessionCall,
  kbId: string,
  visibility: KnowledgeBaseVisibility,
): Promise<KnowledgeBase> {
  return request<KnowledgeBase>(`/kbs/${kbId}`, {
    token: bearer,
    method: "PATCH",
    json: { visibility },
  });
}

/** An answer without a member list counts as no members, so no base is taken to hold the Lore person by mistake. */
async function listKnowledgeBaseMembers(
  { request, bearer }: SessionCall,
  kbId: string,
): Promise<KnowledgeBaseMember[]> {
  const listed = await request<{ members?: KnowledgeBaseMember[] }>(
    `/kbs/${kbId}/members`,
    { token: bearer, method: "GET" },
  );

  return listed.members ?? [];
}
