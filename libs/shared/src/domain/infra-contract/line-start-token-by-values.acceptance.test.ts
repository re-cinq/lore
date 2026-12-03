import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

interface SecretRef {
  name?: string;
  key?: string;
}

interface InstallValues {
  secrets: { lineStartToken?: string };
  lineStart?: { enabled?: boolean; repos?: string[]; clientNamespace?: string };
  "lore-platform": {
    "lore-api": { lineStart?: unknown };
    platform: { lineStart?: unknown };
  };
}

describe("An outside station service starts a line with a token the values name (line start)", () => {
  it("renders LORE_LINE_START_TOKEN and LORE_LINE_START_REPOS on lore-api only when lineStart.tokenSecret names a Secret, and the chart defaults name none", () => {
    const deployment = read(
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );
    const defaults = parse(
      read("deploy/chart/charts/lore-api-helm/values.yaml"),
    ) as { lineStart?: { tokenSecret?: SecretRef; repos?: string[] } };

    expect({
      guarded: GUARDED_ENV.test(deployment),
      defaults: defaults.lineStart,
    }).toEqual({
      guarded: true,
      defaults: { tokenSecret: { name: "", key: "token" }, repos: [] },
    });
  });

  it("admits the client namespace to lore-api only when platform.lineStart.clientNamespace is set", () => {
    const policies = read("deploy/chart/templates/networkpolicies.yaml");
    const defaults = parse(read("deploy/chart/values.yaml")) as {
      platform: { lineStart?: { clientNamespace?: string } };
    };

    expect({
      defaultNamespace: defaults.platform.lineStart?.clientNamespace,
      readsValue: policies.includes(".Values.platform.lineStart"),
      addedToLoreApiOnlyWhenSet:
        /\{\{- if \$lineStartClient \}\}\{\{ \$loreApiFrom = append \$loreApiFrom \$lineStartClient \| uniq \}\}\{\{ end \}\}/.test(
          policies,
        ),
    }).toEqual({
      defaultNamespace: "",
      readsValue: true,
      addedToLoreApiOnlyWhenSet: true,
    });
  });

  it("writes the token to lore-api's Secret and the client namespace's Secret with one value, only when lineStart.enabled", () => {
    const install = parse(read("deploy/install/values.yaml")) as InstallValues;
    const secrets = read("deploy/install/templates/secrets.yaml");
    const block = lineStartBlock(secrets);

    expect({
      value: install.secrets.lineStartToken,
      lineStart: install.lineStart,
      subchartsOff: [
        install["lore-platform"]["lore-api"].lineStart,
        install["lore-platform"].platform.lineStart,
      ],
      generated:
        /\$lineStartToken := include "lore-install\.value" \(dict "setting" "secrets\.lineStartToken" "provided" \$s\.lineStartToken "namespace" "lore-api" "name" "lore-api-line-start-token" "key" "token" "generate" true "minLength" 32\)/.test(
          block,
        ),
      writtenTo: [
        ...block.matchAll(
          /groupSecret" \(dict "namespace" (\S+) "name" "(\S+)" "kind" "generated" "offline" \$offline "setting" "secrets\.lineStartToken" "inputs" \(dict "token" \$s\.lineStartToken\) "data" \(dict "token" (?:\$lineStartToken|\(first \(splitList "," \$lineStartToken\) \| trim\))\)\)/g,
        ),
      ].map((match) => [match[1], match[2]]),
      emptyReposRefused: read("deploy/install/templates/_helpers.tpl").includes(
        'fail "lineStart.repos must name at least one owner/name when lineStart.enabled"',
      ),
    }).toEqual({
      value: "",
      lineStart: { enabled: false, repos: [], clientNamespace: "" },
      subchartsOff: [undefined, undefined],
      generated: true,
      writtenTo: [
        ['"lore-api"', "lore-api-line-start-token"],
        ["$clientNamespace", "lore-line-start-token"],
      ],
      emptyReposRefused: true,
    });
  });

  it("writes no Secret with secrets.create false, and lists lore-api's line-start Secret among the Secrets the pre-upgrade check requires", () => {
    const secrets = read("deploy/install/templates/secrets.yaml");
    const required = read(
      "deploy/chart/charts/lore-api-helm/templates/_required-secrets.tpl",
    );
    const opening = secrets.indexOf("{{- if .Values.secrets.create }}");
    const closing = secrets.lastIndexOf("{{- end }}");
    const written = secrets.indexOf("{{- if .Values.lineStart.enabled }}");
    const helperTemplates = read("deploy/install/templates/_helpers.tpl");

    expect({
      insideCreateGuard: opening >= 0 && written > opening && written < closing,
      required:
        /\{\{- if \.Values\.lineStart\.tokenSecret\.name \}\}\n- \{namespace: \{\{ \$ns \| quote \}\}, name: \{\{ \.Values\.lineStart\.tokenSecret\.name \| quote \}\}, key: \{\{ \.Values\.lineStart\.tokenSecret\.key \| quote \}\}\}\n\{\{- end \}\}/.test(
          required,
        ),
      checksOutsideCreateGuard:
        !secrets.includes("fail ") &&
        helperTemplates.includes('include "lore-install.lineStartChecks" .'),
    }).toEqual({
      insideCreateGuard: true,
      required: true,
      checksOutsideCreateGuard: true,
    });
  });
});

const GUARDED_ENV =
  /\{\{- if \.Values\.lineStart\.tokenSecret\.name \}\}\s+\{\{- range \.Values\.lineStart\.repos \}\}\s+\{\{- if not \(regexMatch "[^"]+" \(toString \.\)\) \}\}\s+\{\{- fail [^\n]+\}\}\s+\{\{- end \}\}\s+\{\{- end \}\}\s+- name: LORE_LINE_START_TOKEN\s+valueFrom:\s+secretKeyRef:\s+name: \{\{ \.Values\.lineStart\.tokenSecret\.name \}\}\s+key: \{\{ \.Values\.lineStart\.tokenSecret\.key \}\}\s+- name: LORE_LINE_START_REPOS\s+value: \{\{ join "," \.Values\.lineStart\.repos \| quote \}\}\s+\{\{- end \}\}/;

function lineStartBlock(secrets: string): string {
  const start = secrets.indexOf("{{- if .Values.lineStart.enabled }}");
  const end = secrets.indexOf("{{- /* Tokens: a copy in each namespace", start);

  return start < 0 ? "" : secrets.slice(start, end);
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
