import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { run, type SetupContext } from "./setup-context.js";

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

/** Registers `lore-context` at user scope, in place of any registration the laptop holds. */
export function registerServer(
  context: SetupContext,
  registration: Registration,
): void {
  const { claude, localCheckout } = registration;

  run(context, claude, ["mcp", "remove", "-s", "local", SERVER_NAME]);
  run(context, claude, ["mcp", "remove", "-s", "user", SERVER_NAME]);
  enforceTrue(
    run(context, claude, addArguments(context, registration)).ok,
    Error,
    `'claude mcp add -s user ${SERVER_NAME}' failed, so Lore is not registered. Run 'claude mcp list' to inspect, then run setup again`,
  );
  context.say(
    `[lore] MCP server registered${localCheckout ? ` from the checkout ${localCheckout}` : ""} for every repository (user scope)`,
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
