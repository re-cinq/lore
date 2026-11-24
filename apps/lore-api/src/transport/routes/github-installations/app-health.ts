import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";

/** FR-146: the latest start-up findings, kept in memory per server; `null` until the check has resolved with an App. */
export interface AppHealthStore {
  findings: {
    missingPermissions: string[];
    webhookUrlSet: boolean | null;
  } | null;
}

declare module "@hapi/hapi" {
  interface ServerApplicationState {
    appHealth?: AppHealthStore;
  }
}

export function newAppHealthStore(): AppHealthStore {
  return { findings: null };
}

const AppHealthWire = z.object({
  checked: z.boolean(),
  missing_permissions: z.array(z.string()),
  webhook_url_set: z.boolean().nullable(),
});

type AppHealth = z.infer<typeof AppHealthWire>;

/** FR-146: what the startup check found, as the settings page reads it; unchecked until the check has resolved with an App. */
export function appHealthOf(store: AppHealthStore | undefined): AppHealth {
  const findings = store?.findings ?? null;

  if (!findings) {
    return { checked: false, missing_permissions: [], webhook_url_set: null };
  }

  return {
    checked: true,
    missing_permissions: findings.missingPermissions,
    webhook_url_set: findings.webhookUrlSet,
  };
}

/** GET /api/github/app-health — the App permissions and webhook setting the start-up check found missing. Admin scope. */
export function githubAppHealthRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/github/app-health",
    options: zodResponse({ ...bearerScope("admin") }, AppHealthWire, {
      name: "GithubAppHealth",
      description:
        "What the start-up check found missing on the GitHub App: permissions and webhook address",
    }),
    handler: (request) => {
      const { app } = request.server;

      return appHealthOf(app.appHealth);
    },
  };
}
