import type { ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { issueRoute } from "../repos/issue.js";
import { issueSearchRoute } from "./issue-search.js";

export function issueRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [issueRoute(), issueSearchRoute(getPool)];
}
