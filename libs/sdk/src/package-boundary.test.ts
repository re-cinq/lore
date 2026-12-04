import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const SOURCE = dirname(fileURLToPath(import.meta.url));
const ALLOWED = new Set(["zod"]);
const NODE_ONLY = new Set(["cli.ts", "bin.ts", "fake/fake-server.ts"]);

function shippedFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      return shippedFiles(path);
    }

    return /\.(test|fixtures)\.ts$/.test(entry.name) ? [] : [path];
  });
}

function importsIn(text: string): string[] {
  return [
    ...text.matchAll(
      /(?:^|\n)\s*(?:import|export)[^"';]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g,
    ),
  ].map(([, from, bare, dynamic]) => from ?? bare ?? dynamic);
}

describe("the published package", () => {
  it("imports nothing but zod and its own files, and Node built-ins only in the fake Lore's server and command", () => {
    const foreign = shippedFiles(SOURCE).flatMap((file) =>
      importsIn(readFileSync(file, "utf8"))
        .filter(
          (specifier) =>
            !specifier.startsWith(".") &&
            !ALLOWED.has(specifier) &&
            !(
              specifier.startsWith("node:") &&
              NODE_ONLY.has(relative(SOURCE, file))
            ),
        )
        .map((specifier) => `${relative(SOURCE, file)}: ${specifier}`),
    );

    expect(foreign).toEqual([]);
  });

  it("finds node:http, @re-cinq/lore-shared, a bare pg import and a dynamic web-tree-sitter import", () => {
    const sample = `import { z } from "zod";\nimport { createServer } from "node:http";\nexport { Project } from "@re-cinq/lore-shared";\nimport type { A } from "./a.js";\nimport "pg";\nconst tree = await import("web-tree-sitter");`;

    expect(importsIn(sample)).toEqual([
      "zod",
      "node:http",
      "@re-cinq/lore-shared",
      "./a.js",
      "pg",
      "web-tree-sitter",
    ]);
  });

  it("reads no LORE variable, fetches nothing and starts no timer when its index, routes, station or testing entry is imported", async () => {
    const read: string[] = [];
    const environment = process.env;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const intervalSpy = vi.spyOn(globalThis, "setInterval");

    vi.resetModules();
    process.env = new Proxy(environment, {
      get: (target, name) => {
        read.push(String(name));

        return Reflect.get(target, name) as unknown;
      },
    });

    try {
      await Promise.all([
        import("./index.js"),
        import("./routes.js"),
        import("./station/index.js"),
        import("./testing.js"),
      ]);
    } finally {
      process.env = environment;
    }

    expect({
      read: read.filter((name) => name.startsWith("LORE")),
      fetches: fetchSpy.mock.calls.length,
      timers: timeoutSpy.mock.calls.length + intervalSpy.mock.calls.length,
    }).toEqual({ read: [], fetches: 0, timers: 0 });
  });
});
