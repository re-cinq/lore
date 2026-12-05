// The routes that read a repository's knowledge layer: the search and item reads in Lore's own shapes, and the ticket search over its issues.

import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { ticketSearchRoute } from "../tickets/ticket-search.js";
import { knowledgeReadRoutes } from "./knowledge-read.js";

export function knowledgeRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [ticketSearchRoute(getPool), ...knowledgeReadRoutes(getPool)];
}
