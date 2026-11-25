import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

describe("The install gives lore-api the App webhook secret it needs to start (FR-504)", () => {
  it("writes the key lore-api reads GITHUB_APP_WEBHOOK_SECRET from into lore-api's github-app-credentials, generated when unset, and leaves it out of the stations' copy", () => {
    const secrets = read("deploy/install/templates/secrets.yaml");
    const key = /webhookSecretKey:\s*(\S+)/.exec(
      read("deploy/chart/charts/lore-api-helm/values.yaml"),
    )?.[1];
    const written = (secretName: string): string =>
      new RegExp(`"name" "${secretName}"[^\\n]*"data" (\\$\\w+)`).exec(
        secrets,
      )?.[1] ?? "(not written)";
    const definition = (variable: string): string =>
      secrets
        .split("\n")
        .filter((line) => line.includes(`${variable} :=`))
        .join("\n");

    expect({
      key,
      loreApiCopyCarriesKey: definition(
        written("github-app-credentials"),
      ).includes(`dict "${key}" $appWebhookSecret`),
      generatedWhenUnset:
        /\$appWebhookSecret := include "lore-install\.value" \(dict "setting" "secrets\.githubApp\.webhookSecret"[^\n]*"name" "github-app-credentials" "key" "webhook-secret" "generate" true/.test(
          secrets,
        ),
      stationsCopyCarriesKey: definition("$githubApp").includes(`"${key}"`),
    }).toEqual({
      key: "webhook-secret",
      loreApiCopyCarriesKey: true,
      generatedWhenUnset: true,
      stationsCopyCarriesKey: false,
    });
  });

  it("stops the install, naming secrets.githubApp.webhookSecret, when that secret is set to fewer than 32 characters", () => {
    const valueTemplate = definedTemplate(
      read("deploy/install/templates/_helpers.tpl"),
      "lore-install.value",
    );
    const include =
      read("deploy/install/templates/secrets.yaml")
        .split("\n")
        .find((line) => line.includes("$appWebhookSecret :=")) ?? "";

    expect({
      checksTheSuppliedSecret: include.includes(
        '"setting" "secrets.githubApp.webhookSecret" "provided" $s.githubApp.webhookSecret',
      ),
      asksForAtLeast32: include.includes('"minLength" 32'),
      shorterThanMinLengthFails:
        /\{\{- if lt \(len \.provided\) \(int \(\.minLength \| default 0\)\) -\}\}\s*\{\{- fail \(printf "%s is %d characters; it must be at least %d[^"]*" \.setting \(len \.provided\) \(int \.minLength\)\) -\}\}/.test(
          valueTemplate,
        ),
    }).toEqual({
      checksTheSuppliedSecret: true,
      asksForAtLeast32: true,
      shorterThanMinLengthFails: true,
    });
  });
});

function definedTemplate(templateFile: string, name: string): string {
  const start = templateFile.indexOf(`{{- define "${name}" -}}`);

  return start < 0
    ? ""
    : templateFile.slice(start, templateFile.indexOf("{{- end -}}\n\n", start));
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
