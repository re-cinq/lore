import { enforceTrue } from "../../lib/enforce.js";
import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

function findRepoRoot(startUrl: string): string {
  let dir = path.dirname(fileURLToPath(startUrl));

  for (;;) {
    const hasInfra = existsSync(path.join(dir, "infra"));
    const hasWorkflows = existsSync(path.join(dir, ".github"));

    if (hasInfra && hasWorkflows) {
      return dir;
    }
    const parent = path.dirname(dir);

    enforceTrue(
      parent !== dir,
      Error,
      "repo root containing both infra/ and .github/ was not found above the test file",
    );
    dir = parent;
  }
}

function read(file: string): string {
  enforceTrue(
    existsSync(file),
    Error,
    `security-posture: expected infra manifest is missing — ${file}`,
  );

  return readFileSync(file, "utf8");
}

function walkFiles(dir: string): string[] {
  const found: string[] = [];

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      found.push(...walkFiles(full));
      continue;
    }

    if (entry.isFile()) {
      found.push(full);
    }
  }

  return found;
}

const repoRoot = findRepoRoot(import.meta.url);
const chartsDir = path.join(repoRoot, "deploy/chart/charts");
const workflowsDir = path.join(repoRoot, ".github/workflows");
const clusterValues = path.join(
  repoRoot,
  "deploy/clusters/internal-cluster.values.yaml",
);

describe("Workload Identity binding, no long-lived key material (infra charts)", () => {
  const chartFiles = walkFiles(chartsDir);

  it("our GKE cluster's values annotate lore-api, lore-ui and lore-stations with iam.gke.io/gcp-service-account", () => {
    const annotated = [
      ...read(clusterValues).matchAll(
        /iam\.gke\.io\/gcp-service-account: (lore-[a-z]+)@/g,
      ),
    ].map(([, account]) => account);

    expect(annotated).toEqual(["lore-api", "lore-ui", "lore-stations"]);
  });

  it("no chart embeds a PEM private key or a credentials.json reference", () => {
    const pemPrivateKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
    const offenders = chartFiles.filter((file) => {
      const text = read(file);

      return pemPrivateKey.test(text) || text.includes("credentials.json");
    });

    expect(offenders).toEqual([]);
  });
});

describe("GitHub Actions hold no Google credentials (.github/workflows)", () => {
  it("no workflow carries a static key, and any Google auth names a WIF provider", () => {
    const violations = walkFiles(workflowsDir).filter((file) => {
      const text = read(file);
      const hasStaticKey = text.includes("credentials_json:");
      const authWithoutProvider =
        text.includes("google-github-actions/auth") &&
        !text.includes("workload_identity_provider:");

      return hasStaticKey || authWithoutProvider;
    });

    expect(violations).toEqual([]);
  });
});

describe("Dgraph's one pod survives node consolidation (deploy/chart)", () => {
  it("declares a PodDisruptionBudget of minAvailable 1 that selects the Dgraph pod", () => {
    const manifests = read(
      path.join(repoRoot, "deploy/chart/templates/lore-dgraph.yaml"),
    ).split(/^---$/m);
    const budget =
      manifests.find((doc) => /kind: PodDisruptionBudget/.test(doc)) ?? "";
    const statefulSet =
      manifests.find((doc) => /kind: StatefulSet/.test(doc)) ?? "";
    const [, podApp] =
      /template:\s*\n\s*metadata:\s*\n\s*labels:\s*\n\s*app: ([a-z-]+)/.exec(
        statefulSet,
      ) ?? ["", "no pod label found"];
    const [, selectedApp] =
      /selector:\s*\n\s*matchLabels: \{ app: ([a-z-]+) \}/.exec(budget) ?? [
        "",
        "no selector found",
      ];

    expect({
      minAvailable: /minAvailable: 1\b/.test(budget),
      selectedApp,
    }).toEqual({ minAvailable: true, selectedApp: podApp });
  });
});

describe("the user token encryption key has a Secret of its own (FR-025)", () => {
  it("writes lore-user-token-key with the one key `key` and lore-api reads LORE_USER_TOKEN_ENCRYPTION_KEY from it", () => {
    const secrets = read(
      path.join(repoRoot, "deploy/install/templates/secrets.yaml"),
    );
    const deployment = read(
      path.join(chartsDir, "lore-api-helm/templates/deployment.yaml"),
    );
    const installValues = read(
      path.join(repoRoot, "deploy/install/values.yaml"),
    );
    const keySecret = secrets
      .split("\n")
      .find(
        (line) =>
          line.includes("lore-install.groupSecret") &&
          line.includes('"name" "lore-user-token-key"'),
      );
    const keyEnv = deployment.match(
      /- name: LORE_USER_TOKEN_ENCRYPTION_KEY\s+valueFrom:\s+secretKeyRef:\s+name: (.+)\s+key: (.+)/,
    );

    expect({
      data: keySecret?.match(/"data" \(dict ([^)]*)\)/)?.[1],
      env: keyEnv?.slice(1),
      installName: installValues.match(
        /userTokenKeySecret:\s+name: (\S+)/,
      )?.[1],
    }).toEqual({
      data: '"key" $userTokenKey',
      env: [
        "{{ .Values.userTokenKeySecret.name }}",
        "{{ .Values.userTokenKeySecret.key }}",
      ],
      installName: "lore-user-token-key",
    });
  });
});

const networkPolicies = path.join(
  repoRoot,
  "deploy/chart/templates/networkpolicies.yaml",
);

function policyOf(templateDocument: string): { spec: { ingress: unknown } } {
  const withoutDirectives = templateDocument
    .split("\n")
    .filter((line) => !/^\s*\{\{.*\}\}\s*$/.test(line))
    .join("\n");

  return parseYaml(withoutDirectives);
}

function callersByService(template: string): Record<string, string> {
  const services = template.matchAll(
    /\(dict "app" "([a-z-]+)".*"from" \((.*?)\)\)(?: \}\})?$/gm,
  );

  return Object.fromEntries(
    [...services].map(([, app, callers]) => [app, callers]),
  );
}

function namespaceOnly(name: string): object {
  return {
    namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": name } },
  };
}

describe("network policies of the platform namespaces (deploy/chart/templates/networkpolicies.yaml)", () => {
  const template = read(networkPolicies);

  it("the Dgraph NetworkPolicy admits only the lore-api pods and its own namespace, not lore-stations", () => {
    const dgraphPolicy = template
      .split(/^---$/m)
      .find((document) => document.includes("name: allow-lore-dgraph"));

    expect(policyOf(dgraphPolicy ?? "").spec.ingress).toEqual([
      {
        from: [
          {
            ...namespaceOnly("lore-api"),
            podSelector: { matchLabels: { app: "lore-api" } },
          },
          { podSelector: {} },
        ],
        ports: [
          { protocol: "TCP", port: 8080 },
          { protocol: "TCP", port: 9080 },
        ],
      },
    ]);
    expect(dgraphPolicy).not.toContain("lore-stations");
  });

  it("the MCP gateway policy admits the agent pods' namespace, with blank and repeated namespaces dropped", () => {
    const agentsNamespace = /^\{\{- \$agents := (.*) \}\}$/m.exec(template);

    expect({
      agents: agentsNamespace?.[1],
      callers: callersByService(template)["lore-mcp-gateway"],
    }).toEqual({
      agents: '(index .Values "lore-mcp-gateway" "agentPods").namespace',
      callers: "list $ingress $floor $agents | compact | uniq",
    });
  });

  it("the web UI policy admits the ingress controller and lore-api", () => {
    expect(callersByService(template)["lore-ui"]).toBe(
      'list $ingress "lore-api"',
    );
  });
});

describe("network policies on the internal cluster (deploy/clusters/internal-cluster.values.yaml)", () => {
  const clusterSettings = parseYaml(read(clusterValues));

  it("the internal cluster enables network policies with its own ingress, monitoring and floor namespaces", () => {
    expect(clusterSettings.platform.networkPolicies).toEqual({
      enabled: true,
      ingressNamespace: "ingress-nginx",
      monitoringNamespace: "monitoring",
      floorNamespace: "floor",
    });
  });

  it("the internal cluster turns repository moves on with the exact string true", () => {
    expect(clusterSettings["lore-api"].env.LORE_REPOSITORY_MOVES).toBe("true");
  });

  it("the internal cluster gives the floor its gateway signing key from Secret Manager", () => {
    const secrets = clusterSettings.platform.externalSecrets as {
      name: string;
      namespace: string;
      keys?: Record<string, string>;
    }[];
    const floorApi = secrets.find(
      (secret) => secret.name === "floor-api" && secret.namespace === "floor",
    );

    expect(floorApi?.keys?.gatewaySigningKey).toBe("floor-gateway-signing-key");
  });

  it("the internal cluster names ai-agents as the agent pods' namespace the MCP gateway admits", () => {
    expect(clusterSettings["lore-mcp-gateway"].agentPods.namespace).toBe(
      "ai-agents",
    );
  });
});
