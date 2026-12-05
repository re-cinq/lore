import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { run, type Ran, type SetupContext } from "./setup-context.js";

const SERVER_NAME = "lore-context";
const LOCAL_SERVER = "apps/mcp-server/dist/index.js";
const USAGE = "setup [--local <checkout>]";

interface Registration {
  claude: string;
  npx: string;
  apiUrl: string;
  /** The checkout whose bundle is registered in place of the launcher. */
  localCheckout: string | null;
}

/** The checkout `setup --local <checkout>` names, or null when setup has no option. */
export function localCheckoutOf(context: SetupContext): string | null {
  if (context.args.length === 0) {
    return null;
  }
  const [option, ...paths] = context.args;
  const stray = option === "--local" ? paths.at(1) : option;
  const path = paths.at(0);

  enforceTrue(
    stray === undefined,
    Error,
    `unknown option ${String(stray)}. Usage: ${USAGE}`,
  );
  enforceTrue(
    path,
    Error,
    "--local needs the path of a Lore checkout: setup --local <checkout>",
  );

  return builtCheckout(resolve(context.cwd, path));
}

function builtCheckout(checkout: string): string {
  enforceTrue(
    existsSync(join(checkout, LOCAL_SERVER)),
    Error,
    `${join(checkout, LOCAL_SERVER)} does not exist. Run 'npm run bundle -w @re-cinq/lore-mcp' in the checkout, then run setup again`,
  );

  return checkout;
}

/** Registers `lore-context` at user scope, in place of any registration the laptop holds; a refused add puts those back. */
export function registerServer(
  context: SetupContext,
  registration: Registration,
): void {
  const { claude, localCheckout } = registration;
  const found = registrationsFound(context);

  run(context, claude, ["mcp", "remove", "-s", "local", SERVER_NAME]);
  run(context, claude, ["mcp", "remove", "-s", "user", SERVER_NAME]);

  const added = run(context, claude, addArguments(context, registration));

  enforceTrue(
    added.ok,
    Error,
    `'claude mcp add -s user ${SERVER_NAME}' failed (${added.cause})${added.ok ? "" : putBack(context, claude, found)}. Run 'claude mcp list' to inspect, then run setup again`,
  );
  context.say(
    `[lore] MCP server registered${localCheckout ? ` from the checkout ${localCheckout}` : ""} for every repository (user scope)`,
  );
}

interface FoundRegistration {
  scope: "user" | "local";
  server: unknown;
}

type Entries = Record<string, unknown>;

/** What Claude Code holds for `lore-context` before setup removes it: at user scope, and at local scope for the folder setup was started in. */
function registrationsFound(context: SetupContext): FoundRegistration[] {
  const config = claudeConfig(context);
  const project = entriesOf(entriesOf(config.projects)[context.cwd]);
  const found: FoundRegistration[] = [
    { scope: "user", server: entriesOf(config.mcpServers)[SERVER_NAME] },
    { scope: "local", server: entriesOf(project.mcpServers)[SERVER_NAME] },
  ];

  return found.filter(({ server }) => server !== undefined);
}

/** Empty for a file that is missing, is not JSON or holds no object: the read must never be why setup fails. */
function claudeConfig(context: SetupContext): Entries {
  const file = join(
    context.env.CLAUDE_CONFIG_DIR ?? context.home,
    ".claude.json",
  );

  try {
    return entriesOf(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

function entriesOf(value: unknown): Entries {
  return typeof value === "object" && value !== null ? (value as Entries) : {};
}

/** Registers what was found again and answers how the error line goes on. */
function putBack(
  context: SetupContext,
  claude: string,
  found: FoundRegistration[],
): string {
  if (found.length === 0) {
    return ". The laptop held no registration to put back";
  }
  const refused = found
    .map(({ scope, server }) => ({
      scope,
      ...registeredAgain(context, claude, { scope, server }),
    }))
    .filter((restored) => !restored.ok);

  if (refused.length === 0) {
    return ". Lore is registered again as setup found it";
  }

  return `, and putting the old registration back failed too (${refused[0].cause}), so ${whereLoreIs(found, refused)}`;
}

function whereLoreIs(
  found: FoundRegistration[],
  refused: { scope: string }[],
): string {
  const back = found
    .map(({ scope }) => scope)
    .filter((scope) => !refused.some((failed) => failed.scope === scope));

  return back.length === 0
    ? "Lore is registered nowhere"
    : `Lore is back at ${back.join(" and ")} scope only`;
}

/** The JSON goes through stdin: it may hold a token, and arguments show in the process list. */
function registeredAgain(
  context: SetupContext,
  claude: string,
  { scope, server }: FoundRegistration,
): Ran {
  return run(
    context,
    claude,
    ["mcp", "add-json", "-s", scope, SERVER_NAME, "-"],
    JSON.stringify(server),
  );
}

/** The variables follow the server name: `claude mcp add` reads every argument after `-e` as a variable. */
function addArguments(
  context: SetupContext,
  registration: Registration,
): string[] {
  return [
    "mcp",
    "add",
    "-s",
    "user",
    SERVER_NAME,
    ...variablesOf(context, registration).flatMap((variable) => [
      "-e",
      variable,
    ]),
    "--",
    ...commandOf(context, registration.localCheckout),
  ];
}

/** The launcher gets the Node that ran setup because Claude Code may start it with a PATH that holds none. */
function variablesOf(
  context: SetupContext,
  { apiUrl, npx, localCheckout }: Registration,
): string[] {
  return localCheckout
    ? [`LORE_API_URL=${apiUrl}`]
    : [
        `LORE_API_URL=${apiUrl}`,
        `LORE_NODE=${context.nodePath}`,
        `LORE_NPX=${npx}`,
      ];
}

function commandOf(
  context: SetupContext,
  localCheckout: string | null,
): string[] {
  return localCheckout
    ? [context.nodePath, join(localCheckout, LOCAL_SERVER)]
    : [join(context.home, ".lore/bin/lore-mcp")];
}
