import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// An esbuild plugin that reads the workspace libraries from their TypeScript source,
// so a bundle needs no library build first. `external` imports stay out of the file.
export function workspaceSource({ libraries, external = [] }) {
  const sources = libraries
    .flatMap(sourcesOf)
    .sort((a, b) => specificity(b.specifier) - specificity(a.specifier));

  return {
    name: "workspace-source",
    setup(esbuild) {
      esbuild.onResolve({ filter: /^@re-cinq\/lore-/ }, ({ path }) => {
        if (external.includes(path)) {
          return { path, external: true };
        }

        return {
          path: sources.map((candidate) => candidate.match(path)).find(Boolean),
        };
      });
    },
  };
}

function sourcesOf(directory) {
  const manifest = JSON.parse(
    readFileSync(resolve(REPO_ROOT, directory, "package.json"), "utf8"),
  );

  return Object.entries(manifest.exports).map(([subpath, target]) => {
    const specifier =
      subpath === "." ? manifest.name : `${manifest.name}/${subpath.slice(2)}`;
    const source = resolve(REPO_ROOT, directory, sourceOf(target.default));

    return { specifier, match: matcherOf(specifier, source) };
  });
}

function sourceOf(distPath) {
  return distPath.replace(/^\.\/dist\//, "./src/").replace(/\.js$/, ".ts");
}

function matcherOf(specifier, source) {
  if (!specifier.includes("*")) {
    return (path) => (path === specifier ? source : undefined);
  }
  const [head, tail] = specifier.split("*");
  const [sourceHead, sourceTail] = source.split("*");

  return (path) =>
    path.startsWith(head) && path.endsWith(tail)
      ? `${sourceHead}${path.slice(head.length, path.length - tail.length)}${sourceTail}`
      : undefined;
}

function specificity(specifier) {
  return specifier.length - (specifier.includes("*") ? 1000 : 0);
}
