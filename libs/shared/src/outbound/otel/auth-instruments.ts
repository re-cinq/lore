import type { Meter } from "@opentelemetry/api";

export function authInstruments(meter: Meter) {
  return {
    ...credentialInstruments(meter),
    ...migrationInstruments(meter),
    ...githubAuthInstruments(meter),
  };
}

function credentialInstruments(meter: Meter) {
  return {
    authRefusals: meter.createCounter("lore.auth.refusals", {
      description: "Requests lore-api refused, by reason",
    }),
    identityTokenRefusals: meter.createCounter(
      "lore.auth.identity_token_refusals",
      {
        description:
          "CI identity tokens (OIDC JWTs) lore-api refused as untrusted, expired, misaddressed or from a repository not onboarded",
      },
    ),
  };
}

function migrationInstruments(meter: Meter) {
  return {
    sharedTokenUses: meter.createCounter("lore.auth.shared_token_uses", {
      description:
        "Requests accepted on the shared admin token (LORE_INGEST_TOKEN), by caller",
    }),
    reposOnSharedWebhookSecret: meter.createObservableGauge(
      "lore.repos.on_shared_webhook_secret",
      {
        description: "Repositories still on the shared webhook secret",
      },
    ),
    reposWorkflowNotMoved: meter.createObservableGauge(
      "lore.repos.workflow_not_moved",
      {
        description: "Repositories whose workflow is not yet moved",
      },
    ),
  };
}

function githubAuthInstruments(meter: Meter) {
  return {
    tokenRefreshFailures: meter.createCounter(
      "lore.auth.token_refresh_failures",
      {
        description: "GitHub user-token refreshes that failed",
      },
    ),
    revocationFailures: meter.createCounter("lore.auth.revocation_failures", {
      description: "GitHub App revocation events that failed to be handled",
    }),
    mcpStaticAuthUses: meter.createCounter("lore.mcp.static_auth_uses", {
      description:
        "MCP gateway requests served on the static lore-mcp-auth token, by whether the pod named its run",
    }),
  };
}
