#!/usr/bin/env node
// Writes the register of subjects a spec model may say something about: every route of lore-api, every MCP tool and every page of the web UI, each spelled once, read from the code.
// Names no code lists (a route outside the OpenAPI document, a route a spec plans) come from specs/vocabulary/subjects-extra.json, written by hand.
// usage: subjects.mjs <out.json>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const METHODS = ["get", "post", "put", "patch", "delete"];

const filesUnder = (folder) => readdirSync(folder, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));

function routes() {
  const { paths } = JSON.parse(readFileSync(join(REPO, "apps", "lore-api", "openapi.json"), "utf8"));

  return Object.entries(paths).flatMap(([path, methods]) => METHODS.filter((method) => methods[method]).map((method) => `${method.toUpperCase()} ${path}`));
}

function tools() {
  const sources = filesUnder(join(REPO, "apps", "mcp-server", "src")).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));

  return [...new Set(sources.flatMap((file) => [...readFileSync(file, "utf8").matchAll(/"(lore_[a-z_]+)"/g)].map(([, name]) => name)))];
}

function pages() {
  const app = join(REPO, "apps", "web-ui", "src", "app");

  return filesUnder(app)
    .filter((file) => file.endsWith(`${"/"}page.tsx`))
    .map((file) => file.slice(app.length, -"/page.tsx".length).replaceAll(/\[\.\.\.(\w+)\]/g, "{$1}").replaceAll(/\[(\w+)\]/g, "{$1}").replaceAll(/\/\([^)]+\)/g, "") || "/");
}

const extra = JSON.parse(readFileSync(join(REPO, "specs", "vocabulary", "subjects-extra.json"), "utf8"));
const named = (kind, names) => [...new Set([...names, ...(extra[kind] ?? [])])].sort();

const register = {
  routes: { pattern: "^(GET|POST|PUT|PATCH|DELETE) /", names: named("routes", routes()) },
  tools: { pattern: "^lore_", names: named("tools", tools()) },
  pages: { pattern: "^/", names: named("pages", pages()) },
};

writeFileSync(process.argv[2], `${JSON.stringify(register, null, 2)}\n`);
console.log(`[lore] ${register.routes.names.length} routes, ${register.tools.names.length} tools, ${register.pages.names.length} pages`);
