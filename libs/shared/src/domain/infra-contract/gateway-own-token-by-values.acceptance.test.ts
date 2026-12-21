import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const HOLDERS = ["lore-api", "lore-mcp-gateway"] as const;
const CHART_OF = {
  "lore-api": "lore-api-helm",
  "lore-mcp-gateway": "lore-mcp-helm",
};
const ONE_SECRET = { name: "lore-gateway-token", key: "token" };

interface SecretRef {
  name?: string;
  key?: string;
}

type Platform = Record<string, { gatewayTokenSecret?: SecretRef } | undefined>;

interface ExternalSecret {
  name: string;
  namespace: string;
  keys: Record<string, string>;
}

describe("The gateway's own token reaches the gateway and lore-api from one Secret the values name (FR-529)", () => {
  it("renders LORE_GATEWAY_TOKEN on lore-api and the gateway only when gatewayTokenSecret names a Secret, and the chart defaults name none", () => {
    expect(
      HOLDERS.map((holder) => ({
        holder,
        guarded: GUARDED_ENV.test(
          read(
            `deploy/chart/charts/${CHART_OF[holder]}/templates/deployment.yaml`,
          ),
        ),
        defaultRef: (
          parse(
            read(`deploy/chart/charts/${CHART_OF[holder]}/values.yaml`),
          ) as {
            gatewayTokenSecret?: SecretRef;
          }
        ).gatewayTokenSecret,
      })),
    ).toEqual(
      HOLDERS.map((holder) => ({
        holder,
        guarded: true,
        defaultRef: { name: "", key: "token" },
      })),
    );
  });

  it("generates the token in a default deploy/install, writes it to one Secret of the lore-api namespace and names that Secret for the gateway and for lore-api", () => {
    const install = parse(read("deploy/install/values.yaml")) as {
      secrets: { gatewayToken?: string };
      "lore-platform": Platform;
    };
    const written = read("deploy/install/templates/secrets.yaml")
      .split("\n")
      .filter((line) => line.includes('"data" (dict "token" $gatewayToken)'));

    expect({
      value: install.secrets.gatewayToken,
      named: namedBy(install["lore-platform"]),
      written,
    }).toEqual({
      value: "",
      named: [ONE_SECRET, ONE_SECRET],
      written: [
        '{{ include "lore-install.groupSecret" (dict "namespace" "lore-api" "name" "lore-gateway-token" "kind" "generated" "offline" $offline "setting" "secrets.gatewayToken" "inputs" (dict "token" $s.gatewayToken) "data" (dict "token" $gatewayToken)) }}',
      ],
    });
  });

  it("names the Secret for the internal cluster's gateway and lore-api and fills it from the Secret Manager key lore-gateway-token", () => {
    const internal = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as Platform & { platform: { externalSecrets: ExternalSecret[] } };

    expect({
      named: namedBy(internal),
      filledFrom: internal.platform.externalSecrets
        .filter((secret) => secret.name === ONE_SECRET.name)
        .map(({ namespace, keys }) => ({ namespace, keys })),
    }).toEqual({
      named: [ONE_SECRET, ONE_SECRET],
      filledFrom: [
        { namespace: "lore-api", keys: { token: "lore-gateway-token" } },
      ],
    });
  });

  it("lets the people gateway read the token only from the Secret gatewayTokenSecret names, and the render check name it as the third and last reader", () => {
    const people = read(
      "deploy/chart/charts/lore-mcp-helm/templates/people.yaml",
    );
    const check = read("scripts/check-lore-platform-render.sh");

    expect({
      fromTheNamedSecret: PEOPLE_ENV.test(people),
      readers: [
        ...(READERS_THE_RENDER_CHECK_ALLOWS.exec(check)?.[1] ?? "").matchAll(
          /"([a-z-]+)"/g,
        ),
      ].map((match) => match[1]),
    }).toEqual({
      fromTheNamedSecret: true,
      readers: ["lore-api", "lore-mcp-gateway", "lore-mcp-people"],
    });
  });
});

describe("The render check's rules on the gateway's own token Secret (FR-529)", () => {
  const check = read("scripts/check-lore-platform-render.sh");

  it("passes a holder that reads the token from lore-gateway-token and fails one that reads another Secret or none", () => {
    const rule = HOLDER_RULE.exec(check)?.[1] ?? "";
    const holder = (env: object[]) => ({
      spec: { template: { spec: { containers: [{ env }] } } },
    });

    expect({
      theOneSecret: jq(rule, holder([tokenFrom("lore-gateway-token")])),
      anotherSecret: jq(rule, holder([tokenFrom("some-other-secret")])),
      none: jq(rule, holder([{ name: "LORE_API_URL", value: "x" }])),
    }).toEqual({ theOneSecret: true, anotherSecret: false, none: false });
  });

  it("passes the three readers and every workload that does not read the Secret, and fails any other workload that reads it by env, envFrom or volume", () => {
    const rule = READER_RULE.exec(check)?.[1] ?? "";
    const reads = { containers: [{ env: [tokenFrom("lore-gateway-token")] }] };
    const verdict = (name: string, pod: object, kind = "Deployment") =>
      jq(rule, { kind, name, pod });

    expect({
      readers: ["lore-api", "lore-mcp-gateway", "lore-mcp-people"].map((name) =>
        verdict(name, reads),
      ),
      anotherByEnv: verdict("lore-stations", reads),
      aJobNamedLikeAReader: verdict("lore-api", reads, "Job"),
      anotherByEnvFrom: verdict("lore-stations", {
        containers: [
          { envFrom: [{ secretRef: { name: "lore-gateway-token" } }] },
        ],
      }),
      anotherByVolume: verdict("lore-stations", {
        containers: [{}],
        volumes: [{ secret: { secretName: "lore-gateway-token" } }],
      }),
      anotherThatReadsItsOwn: verdict("lore-stations", {
        containers: [{ env: [tokenFrom("lore-api-station-token")] }],
      }),
    }).toEqual({
      readers: [true, true, true],
      anotherByEnv: false,
      aJobNamedLikeAReader: false,
      anotherByEnvFrom: false,
      anotherByVolume: false,
      anotherThatReadsItsOwn: true,
    });
  });
});

function tokenFrom(secret: string) {
  return {
    name: "LORE_GATEWAY_TOKEN",
    valueFrom: { secretKeyRef: { name: secret, key: "token" } },
  };
}

function jq(rule: string, input: object): boolean {
  return (
    execFileSync("jq", [rule], {
      input: JSON.stringify(input),
      encoding: "utf8",
    }).trim() === "true"
  );
}

const HOLDER_RULE =
  /the installed \$\{holder\} reads LORE_GATEWAY_TOKEN from lore-gateway-token \(FR-529\)" \\\n\s*'[^']*'"\$holder"'" and (\(\[[^']*\))'/;
const READER_RULE = /read the gateway's own token Secret[^\n]*\n\s*'([^']*)'/;

describe("The internal cluster turns the people gateway on (ADR-057)", () => {
  it("gives the gateway one https address that an ingress routes to lore-mcp-people and that lore-api is told, with lore-api's own address as the place to sign in", () => {
    const internal = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as InternalCluster;
    const people = internal["lore-mcp-gateway"].people;
    const address = new URL(people.publicUrl);

    expect({
      on: people.enabled,
      address: `${address.protocol}//${address.host}${address.pathname}`,
      routedTo: internal.platform.ingresses
        .filter((ingress) => ingress.host === address.host)
        .map(({ namespace, service, port }) => ({ namespace, service, port })),
      toldToLoreApi: internal["lore-api"].env.LORE_MCP_PUBLIC_URL,
      signInAt: people.apiPublicUrl,
    }).toEqual({
      on: true,
      address: people.publicUrl,
      routedTo: [
        { namespace: "lore-api", service: "lore-mcp-people", port: 8080 },
      ],
      toldToLoreApi: people.publicUrl,
      signInAt: internal["lore-api"].env.LORE_API_URL,
    });
    expect(address.protocol).toBe("https:");
  });
});

interface InternalCluster {
  platform: {
    ingresses: {
      host: string;
      namespace: string;
      service: string;
      port: number;
    }[];
  };
  "lore-api": { env: Record<string, string> };
  "lore-mcp-gateway": {
    people: { enabled: boolean; publicUrl: string; apiPublicUrl: string };
  };
}

const PEOPLE_ENV =
  /- name: LORE_GATEWAY_TOKEN\s+valueFrom:\s+secretKeyRef:\s+name: \{\{ required "[^"]+" \.Values\.gatewayTokenSecret\.name \}\}\s+key: \{\{ \.Values\.gatewayTokenSecret\.key \}\}/;
const READERS_THE_RENDER_CHECK_ALLOWS =
  /read the gateway's own token Secret[^\n]*\n\s*'\(\.kind == "Deployment" and \(([^)]*)\)\)/;

const GUARDED_ENV =
  /\{\{- if \.Values\.gatewayTokenSecret\.name \}\}\s+(#[^\n]*\s+)?- name: LORE_GATEWAY_TOKEN\s+valueFrom:\s+secretKeyRef:\s+name: \{\{ \.Values\.gatewayTokenSecret\.name \}\}\s+key: \{\{ \.Values\.gatewayTokenSecret\.key \}\}\s+\{\{- end \}\}/;

function namedBy(platform: Platform): Array<SecretRef | undefined> {
  return HOLDERS.map((holder) => platform[holder]?.gatewayTokenSecret);
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
