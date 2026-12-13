import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { compareContracts, contractOf, parseRender } from "./contract.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const INSTALL_BASE_SETS = [
  "--set",
  "secrets.githubApp.appId=1",
  "--set",
  "secrets.githubApp.privateKey=key",
  "--set",
  "secrets.githubApp.installationId=2",
  "--set",
  "secrets.githubApp.clientId=client",
  "--set",
  "secrets.githubApp.clientSecret=secret",
];

function readYaml(relativePath) {
  return parseYaml(readFileSync(path.join(REPO_ROOT, relativePath), "utf8"));
}

function renderInstallChart(extraArgs = []) {
  const work = mkdtempSync(path.join(tmpdir(), "floor-api-ingress-install-"));

  try {
    cpSync(
      path.join(REPO_ROOT, "deploy/install/templates"),
      path.join(work, "templates"),
      { recursive: true },
    );
    cpSync(
      path.join(REPO_ROOT, "deploy/install/values.yaml"),
      path.join(work, "values.yaml"),
    );
    writeFileSync(
      path.join(work, "Chart.yaml"),
      `apiVersion: v2
name: lore-install
version: 0.1.0
`,
    );

    const rendered = execFileSync(
      "helm",
      [
        "template",
        "lore",
        work,
        "--namespace",
        "lore-floor",
        ...INSTALL_BASE_SETS,
        ...extraArgs,
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );

    return parseRender(rendered);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function renderInstallChartWithoutFloorIngress() {
  const work = mkdtempSync(
    path.join(tmpdir(), "floor-api-ingress-install-before-"),
  );

  try {
    cpSync(
      path.join(REPO_ROOT, "deploy/install/templates"),
      path.join(work, "templates"),
      { recursive: true },
    );
    rmSync(path.join(work, "templates/floor-api-ingress.yaml"));

    const beforeValues = readYaml("deploy/install/values.yaml");

    delete beforeValues.floor.publicUrl;
    delete beforeValues.floor.ingress;
    writeFileSync(path.join(work, "values.yaml"), stringifyYaml(beforeValues));
    writeFileSync(
      path.join(work, "Chart.yaml"),
      `apiVersion: v2
name: lore-install
version: 0.1.0
`,
    );

    const rendered = execFileSync(
      "helm",
      [
        "template",
        "lore",
        work,
        "--namespace",
        "lore-floor",
        ...INSTALL_BASE_SETS,
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );

    return parseRender(rendered);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function renderPlatformChart(installValues, extraArgs = []) {
  const work = mkdtempSync(path.join(tmpdir(), "floor-api-ingress-platform-"));

  try {
    const platformValues = {
      global: installValues.global,
      ...(installValues["lore-platform"] ?? {}),
    };
    const valuesFile = path.join(work, "platform-values.yaml");

    writeFileSync(valuesFile, stringifyYaml(platformValues));

    const rendered = execFileSync(
      "helm",
      [
        "template",
        "lore-platform",
        path.join(REPO_ROOT, "deploy/chart"),
        "--namespace",
        "lore-floor",
        "--include-crds",
        "-f",
        path.join(REPO_ROOT, "infra/chart-ci-values/umbrella-full.yaml"),
        "-f",
        valuesFile,
        ...extraArgs,
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );

    return parseRender(rendered);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function renderPlatformChartWithoutFloorPublicUrl(installValues) {
  const work = mkdtempSync(
    path.join(tmpdir(), "floor-api-ingress-platform-before-"),
  );

  try {
    const chartDir = path.join(work, "chart");

    cpSync(path.join(REPO_ROOT, "deploy/chart"), chartDir, { recursive: true });

    const deploymentPath = path.join(
      chartDir,
      "charts/lore-api-helm/templates/deployment.yaml",
    );
    const deploymentTemplate = readFileSync(deploymentPath, "utf8");
    const floorPublicUrlBlock = [
      "            {{- with .Values.floor.publicUrl }}",
      "            - name: LORE_FLOOR_PUBLIC_URL",
      "              value: {{ . | quote }}",
      "            {{- end }}",
      "",
    ].join(String.fromCharCode(10));
    const strippedDeployment = deploymentTemplate.replace(
      floorPublicUrlBlock,
      "",
    );

    assert.notEqual(
      strippedDeployment,
      deploymentTemplate,
      "expected deployment.yaml to contain .Values.floor.publicUrl block",
    );
    writeFileSync(deploymentPath, strippedDeployment);

    const apiValuesPath = path.join(
      chartDir,
      "charts/lore-api-helm/values.yaml",
    );
    const apiValues = parseYaml(readFileSync(apiValuesPath, "utf8"));

    delete apiValues.floor.publicUrl;
    writeFileSync(apiValuesPath, stringifyYaml(apiValues));

    const platformValues = {
      global: installValues.global,
      ...(installValues["lore-platform"] ?? {}),
    };
    const valuesFile = path.join(work, "platform-values.yaml");

    writeFileSync(valuesFile, stringifyYaml(platformValues));

    const rendered = execFileSync(
      "helm",
      [
        "template",
        "lore-platform",
        chartDir,
        "--namespace",
        "lore-floor",
        "--include-crds",
        "-f",
        path.join(REPO_ROOT, "infra/chart-ci-values/umbrella-full.yaml"),
        "-f",
        valuesFile,
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );

    return parseRender(rendered);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function loreApiEnv(objects) {
  const deployment = objects.find(
    (obj) =>
      obj.kind === "Deployment" &&
      obj.metadata?.name === "lore-api" &&
      obj.metadata?.namespace === "lore-api",
  );

  assert.ok(deployment, "expected Deployment lore-api/lore-api in render");

  const container =
    deployment.spec?.template?.spec?.containers?.find(
      (c) => c.name === "mcp",
    ) ?? deployment.spec?.template?.spec?.containers?.[0];

  assert.ok(container, "expected container in Deployment lore-api/lore-api");

  return container.env ?? [];
}

function findFloorIngress(objects) {
  return objects.find(
    (obj) =>
      obj.apiVersion === "networking.k8s.io/v1" &&
      obj.kind === "Ingress" &&
      obj.metadata?.name === "lore-floor-api" &&
      obj.metadata?.namespace === "lore-floor",
  );
}

describe("floor API ingress and LORE_FLOOR_PUBLIC_URL (FR25)", () => {
  it("renders no floor API Ingress and no LORE_FLOOR_PUBLIC_URL when off by default", () => {
    const installValues = readYaml("deploy/install/values.yaml");

    assert.deepEqual(
      {
        publicUrl: installValues.floor?.publicUrl,
        enabled: installValues.floor?.ingress?.enabled,
      },
      { publicUrl: "", enabled: false },
    );

    const ingresses = renderInstallChart().filter(
      (obj) => obj.kind === "Ingress",
    );

    assert.deepEqual(ingresses, []);

    const floorPublicUrl = loreApiEnv(renderPlatformChart(installValues)).find(
      (entry) => entry.name === "LORE_FLOOR_PUBLIC_URL",
    );

    assert.equal(floorPublicUrl, undefined);
  });

  it("renders the exact same install and platform chart contracts as before when floor ingress is off", () => {
    const installValues = readYaml("deploy/install/values.yaml");

    assert.deepEqual(
      compareContracts(
        contractOf(renderInstallChartWithoutFloorIngress()),
        contractOf(renderInstallChart()),
      ),
      [],
    );
    assert.deepEqual(
      compareContracts(
        contractOf(renderPlatformChartWithoutFloorPublicUrl(installValues)),
        contractOf(renderPlatformChart(installValues)),
      ),
      [],
    );
    assert.doesNotMatch(
      readFileSync(
        path.join(REPO_ROOT, "scripts/ci/chart-compat/accepted-changes.yaml"),
        "utf8",
      ),
      /lore-floor-api|LORE_FLOOR_PUBLIC_URL/,
    );
  });

  it("renders a floor API Ingress at the host of floor.publicUrl targeting lore-floor-api when enabled", () => {
    const ingress = findFloorIngress(
      renderInstallChart([
        "--set",
        "floor.ingress.enabled=true",
        "--set",
        "floor.publicUrl=https://floor.example.com",
        "--set",
        "lore-platform.lore-api.floor.publicUrl=https://floor.example.com",
      ]),
    );

    assert.equal(ingress?.metadata?.annotations, undefined);
    assert.deepEqual(
      {
        ingressClassName: ingress?.spec?.ingressClassName,
        tls: ingress?.spec?.tls,
      },
      {
        ingressClassName: undefined,
        tls: [
          {
            hosts: ["floor.example.com"],
            secretName: "lore-floor-api-tls",
          },
        ],
      },
    );
    assert.deepEqual(ingress?.spec?.rules, [
      {
        host: "floor.example.com",
        http: {
          paths: [
            {
              path: "/",
              pathType: "Prefix",
              backend: {
                service: {
                  name: "lore-floor-api",
                  port: { number: 8080 },
                },
              },
            },
          ],
        },
      },
    ]);
  });

  it("renders annotations, clusterIssuer, ingressClassName, tlsSecretName, and a port-stripped host when configured", () => {
    const ingress = findFloorIngress(
      renderInstallChart([
        "--set",
        "floor.ingress.enabled=true",
        "--set",
        "floor.publicUrl=https://floor.example.com:8443",
        "--set",
        "lore-platform.lore-api.floor.publicUrl=https://floor.example.com:8443",
        "--set",
        "floor.ingress.className=nginx",
        "--set",
        "floor.ingress.clusterIssuer=letsencrypt",
        "--set",
        "floor.ingress.tlsSecretName=custom-floor-tls",
        "--set",
        String.raw`floor.ingress.annotations.external-dns\.alpha\.kubernetes\.io/ttl=60s`,
      ]),
    );

    assert.deepEqual(ingress?.metadata?.annotations, {
      "cert-manager.io/cluster-issuer": "letsencrypt",
      "external-dns.alpha.kubernetes.io/ttl": "60s",
    });
    assert.deepEqual(
      {
        ingressClassName: ingress?.spec?.ingressClassName,
        tls: ingress?.spec?.tls,
      },
      {
        ingressClassName: "nginx",
        tls: [
          {
            hosts: ["floor.example.com"],
            secretName: "custom-floor-tls",
          },
        ],
      },
    );
    assert.equal(ingress?.spec?.rules?.[0]?.host, "floor.example.com");
  });

  it("omits spec.tls on the floor API Ingress when floor.publicUrl uses http", () => {
    const ingress = findFloorIngress(
      renderInstallChart([
        "--set",
        "floor.ingress.enabled=true",
        "--set",
        "floor.publicUrl=http://floor.example.com",
        "--set",
        "lore-platform.lore-api.floor.publicUrl=http://floor.example.com",
      ]),
    );

    assert.equal(ingress?.spec?.tls, undefined);
    assert.equal(ingress?.spec?.rules?.[0]?.host, "floor.example.com");
  });

  it("carries LORE_FLOOR_PUBLIC_URL on lore-api from floor.publicUrl when enabled", () => {
    const installValues = readYaml("deploy/install/values.yaml");
    const platformObjects = renderPlatformChart(installValues, [
      "--set",
      "lore-api.floor.publicUrl=https://floor.example.com",
    ]);
    const floorPublicUrl = loreApiEnv(platformObjects).find(
      (entry) => entry.name === "LORE_FLOOR_PUBLIC_URL",
    );

    assert.equal(floorPublicUrl?.value, "https://floor.example.com");
  });

  it("fails to render when floor ingress is enabled without a matching floor.publicUrl and lore-platform.lore-api.floor.publicUrl", () => {
    assert.throws(
      () => renderInstallChart(["--set", "floor.ingress.enabled=true"]),
      /floor\.publicUrl is required when floor\.ingress\.enabled is true/,
    );
    assert.throws(
      () =>
        renderInstallChart([
          "--set",
          "floor.ingress.enabled=true",
          "--set",
          "floor.publicUrl=https://floor.example.com",
        ]),
      /lore-platform\.lore-api\.floor\.publicUrl must match floor\.publicUrl/,
    );
  });

  it("fails to render when floor.publicUrl has no valid http or https host", () => {
    assert.throws(
      () =>
        renderInstallChart([
          "--set",
          "floor.ingress.enabled=true",
          "--set",
          "floor.publicUrl=https://",
          "--set",
          "lore-platform.lore-api.floor.publicUrl=https://",
        ]),
      /floor\.publicUrl must be an http:\/\/ or https:\/\/ URL with a host/,
    );
    assert.throws(
      () =>
        renderInstallChart([
          "--set",
          "floor.ingress.enabled=true",
          "--set",
          "floor.publicUrl=floor.example.com",
          "--set",
          "lore-platform.lore-api.floor.publicUrl=floor.example.com",
        ]),
      /floor\.publicUrl must be an http:\/\/ or https:\/\/ URL with a host/,
    );
  });

  it("fails to render when floor.publicUrl or lore-platform.lore-api.floor.publicUrl is set while floor.ingress.enabled is false", () => {
    assert.throws(
      () =>
        renderInstallChart([
          "--set",
          "floor.publicUrl=https://floor.example.com",
        ]),
      /floor\.publicUrl is set while floor\.ingress\.enabled is false/,
    );
    assert.throws(
      () =>
        renderInstallChart([
          "--set",
          "lore-platform.lore-api.floor.publicUrl=https://floor.example.com",
        ]),
      /lore-platform\.lore-api\.floor\.publicUrl is set while floor\.ingress\.enabled is false/,
    );
  });
});
