// Checks the workspaces a script's `npm run build -w …` line names against the workspace manifests: a workspace the adapter imports and nobody builds fails every install (#4496).
import { readdirSync, readFileSync } from "node:fs";

export function chainProblems(chain, { manifests, adapter }) {
  const imports = workspaceImports(manifests);
  const needed = neededBy(adapter, imports);

  return [
    ...[...needed].flatMap((workspace) =>
      importProblems(workspace, { chain, imports }),
    ),
    ...chain
      .filter((workspace) => !needed.has(workspace))
      .map(
        (workspace) =>
          `${workspace} is built, and the adapter does not need it`,
      ),
  ];
}

export function scriptChain(script) {
  const [line = ""] = /npm run build( -w [@\w/-]+)+/.exec(script) ?? [];

  return [...line.matchAll(/-w ([@\w/-]+)/g)].map(([, workspace]) => workspace);
}

export function workspaceManifests(root) {
  return ["libs", "apps"].flatMap((folder) =>
    readdirSync(new URL(`${folder}/`, root)).flatMap((workspace) =>
      manifestAt(new URL(`${folder}/${workspace}/package.json`, root)),
    ),
  );
}

function manifestAt(url) {
  try {
    return [JSON.parse(readFileSync(url, "utf8"))];
  } catch {
    return [];
  }
}

function workspaceImports(manifests) {
  const names = new Set(manifests.map((manifest) => manifest.name));

  return new Map(
    manifests.map((manifest) => [
      manifest.name,
      Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
      }).filter((dependency) => names.has(dependency)),
    ]),
  );
}

function neededBy(workspace, imports, seen = new Set()) {
  if (seen.has(workspace)) {
    return seen;
  }
  seen.add(workspace);
  (imports.get(workspace) ?? []).forEach((imported) =>
    neededBy(imported, imports, seen),
  );

  return seen;
}

function importProblems(workspace, { chain, imports }) {
  const builtAt = chain.indexOf(workspace);

  return (imports.get(workspace) ?? []).flatMap((imported) => {
    const importedAt = chain.indexOf(imported);

    if (importedAt < 0) {
      return [`${imported} is never built, and ${workspace} imports it`];
    }

    return importedAt > builtAt && builtAt >= 0
      ? [`${imported} is built after ${workspace}, which imports it`]
      : [];
  });
}
