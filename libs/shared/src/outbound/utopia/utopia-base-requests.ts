// A person's calls on the knowledge bases themselves, under their session: the bases of a workspace, a new one, a base's visibility and its member list.

import type {
  KnowledgeBase,
  KnowledgeBaseMember,
  KnowledgeBaseVisibility,
  UtopiaSession,
} from "./utopia-client.js";
import type { SessionCall } from "./utopia-source-requests.js";

type BaseCalls = Pick<
  UtopiaSession,
  | "listKnowledgeBases"
  | "createKnowledgeBase"
  | "restrictKnowledgeBase"
  | "openKnowledgeBase"
  | "listKnowledgeBaseMembers"
>;

export function baseCallsOf(call: SessionCall): BaseCalls {
  return {
    listKnowledgeBases: (workspaceId) => listKnowledgeBases(call, workspaceId),
    createKnowledgeBase: (workspaceId, name, visibility = "restricted") =>
      createKnowledgeBase(call, workspaceId, { name, visibility }),
    restrictKnowledgeBase: (kbId) => setVisibility(call, kbId, "restricted"),
    openKnowledgeBase: (kbId) => setVisibility(call, kbId, "open"),
    listKnowledgeBaseMembers: (kbId) => listKnowledgeBaseMembers(call, kbId),
  };
}

function listKnowledgeBases(
  { request, bearer }: SessionCall,
  workspaceId: string,
): Promise<KnowledgeBase[]> {
  return request(`/workspaces/${workspaceId}/kbs`, {
    token: bearer,
    method: "GET",
  });
}

function createKnowledgeBase(
  { request, bearer }: SessionCall,
  workspaceId: string,
  wanted: { name: string; visibility: KnowledgeBaseVisibility },
): Promise<KnowledgeBase> {
  return request<KnowledgeBase>(`/workspaces/${workspaceId}/kbs`, {
    token: bearer,
    json: { ...wanted, kind: "knowledge", ontology_packs: [] },
  });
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
