import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { installPackageFiles } from "../work/install/install-files.js";
import type { BakedBuild } from "../work/versions/baked-build.js";

/** Everything `setup` reads from the machine, so a test can hand it a laptop of its own. */
export interface SetupContext {
  home: string;
  env: NodeJS.ProcessEnv;
  nodePath: string;
  nodeVersion: string;
  assets: string;
  build: BakedBuild;
  /** How long one command setup starts may take before it is stopped. */
  patienceMs: number;
  ask: (question: string) => Promise<string>;
  say: (line: string) => void;
}

const OLDEST_NODE = 22;
const SERVER_NAME = "lore-context";
const DEFAULT_TEAM = "platform";
// Sign-in and every answer travel to this address: plain http is for a stack on the laptop only.
const API_URL =
  /^(https:\/\/[^\s/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/;
const EDITORS = ["code", "code-insiders", "cursor", "codium"];
const SPECIFY_INSTALLERS = [
  ["pipx", "install", "specify-cli"],
  ["uv", "tool", "install", "specify-cli"],
  ["pip", "install", "--user", "specify-cli"],
];

/** Installs Lore on this laptop from the package; answers the exit code. */
export async function runSetup(context: SetupContext): Promise<number> {
  try {
    await setUp(context);

    return 0;
  } catch (error) {
    context.say(
      `[lore] Error: ${error instanceof Error ? error.message : String(error)}`,
    );

    return 1;
  }
}

async function setUp(context: SetupContext): Promise<void> {
  const tools = requiredTools(context);
  const apiUrl = await apiUrlOf(context, tools.git);
  const installed = installPackageFiles(context, context.build);

  context.say(
    `[lore] Installed Lore ${installed.version}: ${installed.bin.length} scripts in ~/.lore/bin, ${installed.skills.length} skills in ~/.claude/skills`,
  );
  register(context, tools, apiUrl);
  mergeSettings(context, tools.git);
  writeAgentId(context);
  installExtension(context);
  installSpecify(context);
  installAgentDb(context, tools.npm);
  context.say(
    "[lore] Setup complete. Restart Claude Code, then sign in with the lore_sign_in tool.",
  );
}

interface Tools {
  claude: string;
  git: string;
  npx: string;
  npm: string | null;
}

function requiredTools(context: SetupContext): Tools {
  enforceNode(context.nodeVersion);

  return {
    git: required(context, "git", "Install git from https://git-scm.com"),
    claude: required(
      context,
      "claude",
      "Install Claude Code from https://claude.com/claude-code, then run setup again",
    ),
    npx:
      besideNode(context, "npx") ??
      required(
        context,
        "npx",
        "npx ships with Node.js: check your Node.js installation",
      ),
    npm: besideNode(context, "npm") ?? onPath(context, "npm"),
  };
}

function enforceNode(nodeVersion: string): void {
  enforceTrue(
    Number.parseInt(nodeVersion, 10) >= OLDEST_NODE,
    Error,
    `Node.js >= ${OLDEST_NODE} is required, found v${nodeVersion}. Install Node.js ${OLDEST_NODE} or newer from https://nodejs.org`,
  );
}

function required(
  context: SetupContext,
  command: string,
  hint: string,
): string {
  const found = onPath(context, command);

  enforceTrue(
    found,
    Error,
    `'${command}' is required but was not found. ${hint}`,
  );

  return found;
}

function besideNode(context: SetupContext, command: string): string | null {
  const beside = join(dirname(context.nodePath), command);

  return isExecutable(beside) ? beside : null;
}

function onPath(context: SetupContext, command: string): string | null {
  const folders = (context.env.PATH ?? "").split(delimiter).filter(Boolean);

  return (
    folders
      .map((folder) => join(folder, command))
      .find((candidate) => isExecutable(candidate)) ?? null
  );
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

async function apiUrlOf(context: SetupContext, git: string): Promise<string> {
  const known =
    context.env.LORE_API_URL ||
    run(context, git, ["config", "--global", "lore.api-url"]).stdout.trim();
  const apiUrl = (
    known ||
    (await context.ask("[lore] Lore API URL (ask the platform team): "))
  ).trim();

  enforceApiUrl(apiUrl);

  if (!run(context, git, ["config", "--global", "lore.api-url", apiUrl]).ok) {
    context.say(
      "[lore] Warning: could not store the API URL in git config; the next setup will ask for it again",
    );
  }

  return apiUrl;
}

function enforceApiUrl(apiUrl: string): void {
  enforceTrue(
    apiUrl,
    Error,
    "no Lore API URL. Run setup again with LORE_API_URL=<url> set.",
  );
  enforceTrue(
    API_URL.test(apiUrl),
    Error,
    `'${apiUrl}' is no Lore API URL. It starts with https://, for example https://lore-api.example.com (http:// only for localhost)`,
  );
}

function register(context: SetupContext, tools: Tools, apiUrl: string): void {
  run(context, tools.claude, ["mcp", "remove", "-s", "local", SERVER_NAME]);
  run(context, tools.claude, ["mcp", "remove", "-s", "user", SERVER_NAME]);

  const added = run(context, tools.claude, [
    "mcp",
    "add",
    "-s",
    "user",
    SERVER_NAME,
    ...launcherArguments(context, tools, apiUrl),
  ]);

  enforceTrue(
    added.ok,
    Error,
    `'claude mcp add -s user ${SERVER_NAME}' failed, so Lore is not registered. Run 'claude mcp list' to inspect, then run setup again`,
  );
  context.say("[lore] MCP server registered for every repository (user scope)");
}

function mergeSettings(context: SetupContext, git: string): void {
  const team = teamOf(context, git);
  const merged = run(context, context.nodePath, [
    join(context.home, ".lore/bin/lore-merge-settings.js"),
    team,
  ]);

  enforceTrue(
    merged.ok,
    Error,
    `~/.lore/bin/lore-merge-settings.js failed (${merged.cause}), so ~/.claude/settings.json was not updated. Fix that, then run setup again`,
  );
  context.say(
    `[lore] Hooks and status line merged into ~/.claude/settings.json for team "${team}"`,
  );
}

function teamOf(context: SetupContext, git: string): string {
  const stored = run(context, git, ["config", "--global", "lore.team"]);

  if (stored.ok && stored.stdout.trim()) {
    return stored.stdout.trim();
  }

  if (
    !run(context, git, ["config", "--global", "lore.team", DEFAULT_TEAM]).ok
  ) {
    context.say(
      `[lore] Warning: could not store the team in git config; setup merges for "${DEFAULT_TEAM}"`,
    );
  }

  return DEFAULT_TEAM;
}

/** They follow the server name: `claude mcp add` reads every argument after `-e` as a variable. The launcher gets the Node that ran setup because Claude Code may start it with a PATH that holds none. */
function launcherArguments(
  context: SetupContext,
  tools: Tools,
  apiUrl: string,
): string[] {
  return [
    "-e",
    `LORE_API_URL=${apiUrl}`,
    "-e",
    `LORE_NODE=${context.nodePath}`,
    "-e",
    `LORE_NPX=${tools.npx}`,
    "--",
    join(context.home, ".lore/bin/lore-mcp"),
  ];
}

function writeAgentId(context: SetupContext): void {
  const agentId = join(context.home, ".lore/agent-id");

  if (existsSync(agentId)) {
    return;
  }
  mkdirSync(dirname(agentId), { recursive: true });
  writeFileSync(agentId, `${randomUUID()}\n`);
}

function installExtension(context: SetupContext): void {
  if (context.env.LORE_SKIP_VSCODE === "1") {
    context.say("[lore] vscode: skipped (LORE_SKIP_VSCODE=1)");

    return;
  }
  const vsix = join(context.assets, "lore-vscode.vsix");

  for (const editor of EDITORS.filter((cli) => onPath(context, cli))) {
    const installed = run(context, editor, [
      "--install-extension",
      vsix,
      "--force",
    ]);

    context.say(
      installed.ok
        ? `[lore] vscode: installed into ${editor}; reload the window to load it`
        : `[lore] Warning: vscode: install into ${editor} failed`,
    );
  }
}

function installSpecify(context: SetupContext): void {
  if (onPath(context, "specify")) {
    return;
  }
  const installed = SPECIFY_INSTALLERS.filter(([installer]) =>
    onPath(context, installer),
  ).some(([installer, ...args]) => run(context, installer, args).ok);

  if (!installed) {
    context.say(
      "[lore] Warning: could not install specify-cli (try: pipx install specify-cli)",
    );
  }
}

function installAgentDb(context: SetupContext, npm: string | null): void {
  if (!npm || onPath(context, "agentdb")) {
    return;
  }
  const installed = run(context, npm, [
    "install",
    "-g",
    "agentdb",
    "--ignore-scripts",
    "--silent",
  ]);

  if (!installed.ok) {
    context.say(
      "[lore] Warning: could not install agentdb (try: npm install -g agentdb)",
    );
  }
}

interface Ran {
  ok: boolean;
  stdout: string;
  /** Why it failed: what stopped it, else what it wrote to stderr, else its exit status. */
  cause: string;
}

function run(context: SetupContext, command: string, args: string[]): Ran {
  const ran = spawnSync(command, args, {
    env: { ...context.env, HOME: context.home },
    encoding: "utf8",
    timeout: context.patienceMs,
  });

  return {
    ok: ran.status === 0,
    stdout: ran.stdout,
    cause:
      ran.error?.message ?? (ran.stderr.trim() || `exit ${String(ran.status)}`),
  };
}
