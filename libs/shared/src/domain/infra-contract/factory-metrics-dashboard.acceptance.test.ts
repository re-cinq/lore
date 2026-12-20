import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { enforceTrue } from "../../lib/enforce.js";

interface PrometheusRuleEntry {
  record?: unknown;
  expr?: unknown;
}

interface PrometheusRuleGroup {
  rules?: PrometheusRuleEntry[];
}

interface PrometheusRuleDoc {
  kind?: unknown;
  spec?: {
    groups?: PrometheusRuleGroup[];
  };
}

interface RecordingRule {
  record: string;
  expr: string;
}

interface GrafanaTarget {
  expr?: unknown;
}

interface GrafanaThresholdStep {
  color?: unknown;
  value?: unknown;
}

interface GrafanaPanel {
  title?: unknown;
  description?: unknown;
  targets?: GrafanaTarget[];
  panels?: GrafanaPanel[];
  fieldConfig?: {
    defaults?: {
      thresholds?: {
        steps?: GrafanaThresholdStep[];
      };
    };
  };
}

interface GrafanaDashboard {
  file: string;
  panels: GrafanaPanel[];
}

const repoRoot = findRepoRoot(import.meta.url);

describe("factory metrics constant-price recording rule and derived Grafana panels", () => {
  it("defines a PrometheusRule recording rule in monitoring.yaml computing constant-price cost from per-model token counters and baseline Anthropic/Gemini rates", () => {
    const constantPriceRules = loadRecordingRules().filter(isConstantPriceRule);
    const combinedExpr = constantPriceRules.map((rule) => rule.expr).join("\n");

    expect({
      hasConstantPriceRule: constantPriceRules.length > 0,
      coversClaudeModels: /claude-/.test(combinedExpr),
      coversGeminiModels: /gemini-/.test(combinedExpr),
    }).toEqual({
      hasConstantPriceRule: true,
      coversClaudeModels: true,
      coversGeminiModels: true,
    });
  });

  it("includes Grafana dashboard panels for median and P85 quantiles, _count with a not-enough-runs threshold, offset 1w weekly trend, pipeline_version comparison, and the constant-price recording rule", () => {
    const constantPriceRuleNames = loadRecordingRules()
      .filter(isConstantPriceRule)
      .map((rule) => rule.record);
    const panels = loadDashboards().flatMap((board) =>
      collectPanels(board.panels),
    );

    expect({
      hasMedianAndP85Quantiles: panels.some(panelHasMedianAndP85),
      hasMinimumRunsThreshold: panels.some(panelHasMinimumRunsThreshold),
      hasWeeklyOffsetTrend: panels.some(panelHasWeeklyOffsetTrend),
      hasPipelineVersionComparison: panels.some(panelHasPipelineVersion),
      queriesConstantPriceRule: panels.some((panel) =>
        panelQueriesAnyRule(panel, constantPriceRuleNames),
      ),
    }).toEqual({
      hasMedianAndP85Quantiles: true,
      hasMinimumRunsThreshold: true,
      hasWeeklyOffsetTrend: true,
      hasPipelineVersionComparison: true,
      queriesConstantPriceRule: true,
    });
  });

  it("shows the average cost per merged change, the runs stopped for a person and the unclear tickets, reading no series with increase(), which misses what a replaced pod counted", () => {
    const factoryMetrics = loadDashboards().find(
      (board) => board.file === "factory-metrics.json",
    );
    const queries = new Map(
      collectPanels(factoryMetrics?.panels ?? []).map((panel) => [
        panel.title,
        targetExprs(panel).join("\n"),
      ]),
    );
    const added = [
      "Average cost per merged change, last 7 days",
      "Runs stopped for a person, last 7 days",
      "Tickets parked as unclear, last 7 days",
    ].map((title) => queries.get(title) ?? "");

    expect({
      series: added.map((expr) => /(?:lore|floor)_\w+/.exec(expr)?.[0]),
      usesIncrease: added.some((expr) => expr.includes("increase(")),
    }).toEqual({
      series: [
        "lore_change_cost_usd_sum",
        "floor_parks_total",
        "lore_tickets_parked_unclear_total",
      ],
      usesIncrease: false,
    });
  });
});

function loadRecordingRules(): RecordingRule[] {
  const monitoringYaml = readText("deploy/chart/templates/monitoring.yaml");

  return monitoringYaml
    .split(/\n---(?:\n|$)/)
    .filter((chunk) => chunk.includes("kind: PrometheusRule"))
    .flatMap(rulesFromPrometheusChunk);
}

function rulesFromPrometheusChunk(chunk: string): RecordingRule[] {
  const yamlText = chunk
    .replaceAll('{{ "{{" }}', "{{")
    .replaceAll('{{ "}}" }}', "}}")
    .split("\n")
    .filter((line) => !/^\s*\{\{-/.test(line))
    .join("\n");
  const parsed = parseYaml(yamlText) as PrometheusRuleDoc | null;

  if (!parsed || parsed.kind !== "PrometheusRule") {
    return [];
  }

  const groups = parsed.spec?.groups ?? [];

  return groups.flatMap(rulesFromGroup);
}

function rulesFromGroup(group: PrometheusRuleGroup): RecordingRule[] {
  return (group.rules ?? []).flatMap((entry) => {
    if (typeof entry.record === "string" && typeof entry.expr === "string") {
      return [{ record: entry.record, expr: entry.expr }];
    }

    return [];
  });
}

function isConstantPriceRule(rule: RecordingRule): boolean {
  const hasTokenCounter = /_tokens_total\b/.test(rule.expr);
  const hasRateMultiplier = /\*/.test(rule.expr);
  const hasModelDimension = /\bmodel\b/.test(rule.expr);

  return hasTokenCounter && hasRateMultiplier && hasModelDimension;
}

function loadDashboards(): GrafanaDashboard[] {
  const dashboardsDir = path.join(repoRoot, "deploy/chart/files/dashboards");
  const entries = readdirSync(dashboardsDir)
    .filter((name) => name.endsWith(".json"))
    .sort();

  return entries.map((file) => {
    const parsed = JSON.parse(
      readText(path.join("deploy/chart/files/dashboards", file)),
    ) as { panels?: unknown };

    enforceTrue(
      Array.isArray(parsed.panels),
      Error,
      `dashboard ${file} must define a panels array`,
    );

    return { file, panels: parsed.panels as GrafanaPanel[] };
  });
}

function collectPanels(panels: GrafanaPanel[]): GrafanaPanel[] {
  return panels.flatMap((panel) => {
    const nested = Array.isArray(panel.panels)
      ? collectPanels(panel.panels)
      : [];

    return [panel, ...nested];
  });
}

function panelHasMedianAndP85(panel: GrafanaPanel): boolean {
  const exprs = targetExprs(panel);
  const hasMedian = exprs.some((expr) =>
    /histogram_quantile\(\s*0\.5\s*,/.test(expr),
  );
  const hasP85 = exprs.some((expr) =>
    /histogram_quantile\(\s*0\.85\s*,/.test(expr),
  );

  return hasMedian && hasP85;
}

function panelHasMinimumRunsThreshold(panel: GrafanaPanel): boolean {
  const hasCountQuery = targetExprs(panel).some((expr) =>
    /_count\b/.test(expr),
  );
  const hasThresholdSteps = thresholdSteps(panel).length >= 2;
  const mentionsLowSampleLabel = /not enough runs/i.test(JSON.stringify(panel));

  return hasCountQuery && hasThresholdSteps && mentionsLowSampleLabel;
}

function thresholdSteps(panel: GrafanaPanel): GrafanaThresholdStep[] {
  return panel.fieldConfig?.defaults?.thresholds?.steps ?? [];
}

function panelHasWeeklyOffsetTrend(panel: GrafanaPanel): boolean {
  return targetExprs(panel).some((expr) => /\boffset\s+1w\b/.test(expr));
}

function panelHasPipelineVersion(panel: GrafanaPanel): boolean {
  return targetExprs(panel).some((expr) => /\bpipeline_version\b/.test(expr));
}

function panelQueriesAnyRule(
  panel: GrafanaPanel,
  ruleNames: string[],
): boolean {
  return targetExprs(panel).some((expr) =>
    ruleNames.some((name) => expr.includes(name)),
  );
}

function targetExprs(panel: GrafanaPanel): string[] {
  return (panel.targets ?? [])
    .map((target) => target.expr)
    .filter((expr): expr is string => typeof expr === "string");
}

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

function readText(relPath: string): string {
  const full = path.join(repoRoot, relPath);

  enforceTrue(
    existsSync(full),
    Error,
    `factory-metrics-dashboard: expected file is missing — ${full}`,
  );

  return readFileSync(full, "utf8");
}
