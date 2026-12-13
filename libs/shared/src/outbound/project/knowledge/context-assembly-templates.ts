import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

/** YAML template loading + lookup — the ordered list of sections each named template assembles. */

export interface TemplateSection {
  header: string;
  source:
    | "repo"
    | "code"
    | "adrs"
    | "memories"
    | "facts"
    | "graph"
    | "coupling"
    | "episodes"
    | "rules"
    | "cross_repo"
    | "incidents"
    | "history";
  priority: number;
  max_tokens?: number;
}

export interface Template {
  name: string;
  description: string;
  sections: TemplateSection[];
}

const templates = new Map<string, Template>();

// The caller names the directory: templates ship with `libs/server-core`, not with this package, so there is no default to fall back to.
export function loadTemplates(templateDir: string): void {
  if (!existsSync(templateDir)) {
    console.warn(
      `[context-assembly] Templates directory not found: ${templateDir}`,
    );

    return;
  }

  const files = readdirSync(templateDir).filter(
    (f) => f.endsWith(".yaml") || f.endsWith(".yml"),
  );

  for (const file of files) {
    loadTemplateFile(templateDir, file);
  }
  // stderr: the local adapter's stdout is its MCP channel.
  console.error(
    `[context-assembly] Loaded ${templates.size} templates: ${[...templates.keys()].join(", ")}`,
  );
}

function loadTemplateFile(templateDir: string, file: string): void {
  try {
    const raw = readFileSync(join(templateDir, file), "utf-8");
    const template = parseYaml(raw) as Partial<Template>;

    if (template.name && template.sections) {
      templates.set(template.name, template as Template);
    }
  } catch (err) {
    console.warn(`[context-assembly] Failed to load template ${file}:`, err);
  }
}

/** The names of every template loaded from YAML, in load order. */
export function loadedTemplateNames(): string[] {
  return [...templates.keys()];
}

export function getTemplate(name: string): Template {
  const found = templates.get(name);

  if (found) {
    return found;
  }
  console.warn(
    `[context-assembly] Unknown template "${name}"; falling back to "default"`,
  );

  return (
    templates.get("default") || {
      name: "default",
      description: "Fallback template",
      sections: [
        { header: "Conventions", source: "repo" as const, priority: 1 },
        { header: "Agent Memory", source: "memories" as const, priority: 2 },
      ],
    }
  );
}

/** The sections an assembly reads. `cross_repo` only when explicitly requested: a linked repo's context is useful when someone asked for it and noise when they did not. */
export function activeSections(
  template: Template,
  options: { crossRepo?: boolean },
): TemplateSection[] {
  return template.sections.filter(
    (section) => section.source !== "cross_repo" || options.crossRepo,
  );
}
