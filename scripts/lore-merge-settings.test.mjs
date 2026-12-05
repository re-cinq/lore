import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  hasHook,
  removeHooksMatching,
  deduplicateHooks,
  mergeLoreSettings,
} from "./lore-merge-settings.js";

const personalHook = {
  matcher: "",
  hooks: [{ type: "command", command: "echo 'my personal session hook'" }],
};

const loreHook = {
  matcher: "",
  hooks: [
    {
      type: "command",
      command: "node ~/.re-cinq/lore/scripts/lore-merge-settings.js",
    },
  ],
};

test("merge leaves an existing personal SessionStart hook untouched", () => {
  const hooks = { SessionStart: [personalHook] };

  // The lore hook is absent, so the installer adds it rather than overwriting.
  assert.equal(hasHook(hooks, "SessionStart", "lore-merge-settings"), false);
  // The personal hook is recognized and survives the dedup cleanup pass.
  assert.equal(
    hasHook(hooks, "SessionStart", "my personal session hook"),
    true,
  );

  deduplicateHooks(hooks, "SessionStart");

  assert.deepEqual(hooks.SessionStart, [personalHook]);
});

test("deduplicateHooks removes identical duplicate entries and keeps distinct ones", () => {
  const hooks = {
    SessionStart: [
      structuredClone(loreHook),
      structuredClone(loreHook),
      personalHook,
    ],
  };

  deduplicateHooks(hooks, "SessionStart");

  assert.deepEqual(hooks.SessionStart, [loreHook, personalHook]);
});

test("removeHooksMatching removes only entries whose command matches the pattern", () => {
  const beadsHook = {
    matcher: "",
    hooks: [{ type: "command", command: "bd sync --beads" }],
  };
  const hooks = { SessionStart: [beadsHook, personalHook, loreHook] };

  removeHooksMatching(hooks, "SessionStart", /\bbd\b|\.beads|beads/);

  assert.deepEqual(hooks.SessionStart, [personalHook, loreHook]);
});

const OLD_SYNC_HOOK = {
  matcher: "",
  hooks: [
    {
      type: "command",
      command:
        "git -C ~/.re-cinq/lore pull --quiet --ff-only 2>/dev/null; node ~/.re-cinq/lore/scripts/lore-merge-settings.js 2>/dev/null; echo '[lore] Context and task state synced'",
    },
  ],
};

function sessionStartCommands(settings) {
  return settings.hooks.SessionStart.flatMap((entry) =>
    entry.hooks.map((h) => h.command),
  );
}

test("mergeLoreSettings replaces the pulling sync hook with one that checks the deployed version", () => {
  const merged = mergeLoreSettings({
    hooks: { SessionStart: [structuredClone(OLD_SYNC_HOOK)] },
  });
  const sync = sessionStartCommands(merged).filter((c) =>
    c.includes("lore-merge-settings"),
  );

  assert.equal(sync.length, 1);
  assert.doesNotMatch(sync[0], /git .*pull/);
  assert.match(sync[0], /lore-version-check\.mjs/);
});

test("mergeLoreSettings writes no systemPromptSuffix and strips the Lore block an older install left", () => {
  const merged = mergeLoreSettings({
    systemPromptSuffix:
      "Be brief.\n\nIMPORTANT: You have the Lore MCP server (lore-context). Follow these rules strictly:\n\n1. FIRST ACTION: Call lore_assemble_context.",
  });

  assert.equal(merged.systemPromptSuffix, "Be brief.");
});

test("mergeLoreSettings drops a systemPromptSuffix that held only the Lore block", () => {
  const merged = mergeLoreSettings({
    systemPromptSuffix:
      "\nIMPORTANT: You have the Lore MCP server (lore-context). Follow these rules strictly:\n\n1. FIRST ACTION: Call lore_assemble_context.",
  });

  assert.equal("systemPromptSuffix" in merged, false);
});

test("the Stop hook reads owner/repo from an ssh remote on acme.ghe.com and an https remote on ghe.example.com", () => {
  const merged = mergeLoreSettings({});
  const command = merged.hooks.Stop.flatMap((entry) => entry.hooks)
    .map((hook) => hook.command)
    .find((hookCommand) => hookCommand.includes("api/session-summary"));
  const remoteToRepo = command.match(/sed -E '[^']+'/)[0];
  const repoOf = (remote) =>
    execFileSync("sh", ["-c", `echo "$1" | ${remoteToRepo}`, "sh", remote], {
      encoding: "utf8",
    }).trim();

  assert.deepEqual(
    [
      "git@acme.ghe.com:octo/app.git",
      "https://ghe.example.com/octo/app",
      "git@github.com:octo/app.git",
    ].map(repoOf),
    ["octo/app", "octo/app", "octo/app"],
  );
});

const HOME = "/home/ada";
const NPX_BIN = `${HOME}/.lore/bin`;
const CHECKOUT_SCRIPTS = `${HOME}/.re-cinq/lore/scripts`;

function hookOf(command) {
  return { matcher: "", hooks: [{ type: "command", command }] };
}

function oldInstallSettings() {
  return {
    hooks: {
      SessionStart: [
        hookOf(
          "node ~/.re-cinq/lore/scripts/lore-merge-settings.js 2>/dev/null; node ~/.re-cinq/lore/scripts/lore-version-check.mjs 2>/dev/null; echo '[lore] Context and task state synced'",
        ),
        hookOf(
          "bash ~/.re-cinq/lore/scripts/lore-status-cache.sh 2>/dev/null &",
        ),
        hookOf("cat ~/.re-cinq/lore/NOTES.md"),
      ],
    },
    statusLine: {
      type: "command",
      command: `${CHECKOUT_SCRIPTS}/lore-statusline.sh`,
    },
  };
}

function commandsOf(settings, event) {
  return settings.hooks[event].flatMap((entry) =>
    entry.hooks.map((hook) => hook.command),
  );
}

test("run from ~/.lore/bin, replaces an older install's sync, status-cache and statusline commands under ~/.re-cinq/lore with their ~/.lore/bin equivalents", () => {
  const merged = mergeLoreSettings(oldInstallSettings(), NPX_BIN, HOME);

  assert.deepEqual(commandsOf(merged, "SessionStart"), [
    "cat ~/.re-cinq/lore/NOTES.md",
    "node ~/.lore/bin/lore-merge-settings.js 2>/dev/null; node ~/.lore/bin/lore-version-check.mjs 2>/dev/null; echo '[lore] Context and task state synced'",
    "bash ~/.lore/bin/lore-status-cache.sh 2>/dev/null &",
  ]);
  assert.equal(merged.statusLine.command, `${NPX_BIN}/lore-statusline.sh`);
});

test("leaves a personal hook that reads a file under ~/.re-cinq/lore where it is", () => {
  const merged = mergeLoreSettings(oldInstallSettings(), NPX_BIN, HOME);

  assert.equal(
    commandsOf(merged, "SessionStart").filter(
      (command) => command === "cat ~/.re-cinq/lore/NOTES.md",
    ).length,
    1,
  );
});

test("a second run from ~/.lore/bin leaves the same settings, one copy of each hook", () => {
  const once = mergeLoreSettings(oldInstallSettings(), NPX_BIN, HOME);
  const twice = mergeLoreSettings(structuredClone(once), NPX_BIN, HOME);

  assert.deepEqual(twice, once);
});

test("run from ~/.re-cinq/lore/scripts, keeps the commands an older install has today", () => {
  const settings = oldInstallSettings();
  const merged = mergeLoreSettings(
    structuredClone(settings),
    CHECKOUT_SCRIPTS,
    HOME,
  );

  assert.deepEqual(
    commandsOf(merged, "SessionStart").sort(),
    commandsOf(settings, "SessionStart").sort(),
  );
  assert.deepEqual(merged.statusLine, settings.statusLine);
});

test("moves an npx install back to a checkout when run from the checkout, as setup --local does", () => {
  const npx = mergeLoreSettings({}, NPX_BIN, HOME);
  const back = mergeLoreSettings(structuredClone(npx), CHECKOUT_SCRIPTS, HOME);

  assert.deepEqual(
    commandsOf(back, "SessionStart").filter((command) =>
      command.includes(".lore/bin"),
    ),
    [],
  );
  assert.equal(
    back.statusLine.command,
    `${CHECKOUT_SCRIPTS}/lore-statusline.sh`,
  );
});

test("writes a folder outside the home directory, /opt/lore/scripts, as it is and not with ~", () => {
  const merged = mergeLoreSettings({}, "/opt/lore/scripts", HOME);

  assert.match(
    commandsOf(merged, "SessionStart")[0],
    /^node \/opt\/lore\/scripts\/lore-merge-settings\.js /,
  );
});

test("does not take /home/adalovelace for a folder inside /home/ada", () => {
  const merged = mergeLoreSettings({}, "/home/adalovelace/bin", HOME);

  assert.match(
    commandsOf(merged, "SessionStart")[0],
    /^node \/home\/adalovelace\/bin\/lore-merge-settings\.js /,
  );
});

test("keeps a personal command that shares an entry with the older install's status-cache command, and one that only names its cache file", () => {
  const merged = mergeLoreSettings(
    {
      hooks: {
        SessionStart: [
          {
            matcher: "",
            hooks: [
              {
                type: "command",
                command:
                  "bash ~/.re-cinq/lore/scripts/lore-status-cache.sh 2>/dev/null &",
              },
              { type: "command", command: "echo mine" },
            ],
          },
          hookOf("cat ~/.lore/lore-status-cache.json"),
        ],
      },
    },
    NPX_BIN,
    HOME,
  );

  assert.deepEqual(
    commandsOf(merged, "SessionStart").filter(
      (command) => !command.includes("lore-merge-settings"),
    ),
    [
      "echo mine",
      "cat ~/.lore/lore-status-cache.json",
      "bash ~/.lore/bin/lore-status-cache.sh 2>/dev/null &",
    ],
  );
});

test("escapes the space of ~/My Tools/bin so the shell hands node one path", () => {
  const merged = mergeLoreSettings({}, `${HOME}/My Tools/bin`, HOME);
  const [sync, cache] = commandsOf(merged, "SessionStart");

  assert.match(sync, /^node ~\/My\\ Tools\/bin\/lore-merge-settings\.js /);
  assert.equal(
    cache,
    "bash ~/My\\ Tools/bin/lore-status-cache.sh 2>/dev/null &",
  );
});

test("run under a HOME that is a symlink, still writes ~/.lore/bin commands", () => {
  const real = mkdtempSync(join(tmpdir(), "lore-merge-real-"));
  const linked = `${real}-link`;

  symlinkSync(real, linked);
  mkdirSync(join(real, ".lore", "bin"), { recursive: true });
  copyFileSync(
    "scripts/lore-merge-settings.js",
    join(real, ".lore", "bin", "lore-merge-settings.js"),
  );
  execFileSync(
    process.execPath,
    [join(linked, ".lore", "bin", "lore-merge-settings.js")],
    { env: { PATH: process.env.PATH, HOME: linked } },
  );
  const written = JSON.parse(
    readFileSync(join(real, ".claude", "settings.json"), "utf8"),
  );

  assert.equal(
    commandsOf(written, "SessionStart")[0].startsWith(
      "node ~/.lore/bin/lore-merge-settings.js ",
    ),
    true,
  );
});

test("copied to ~/.lore/bin and run there, writes ~/.lore/bin commands into ~/.claude/settings.json", () => {
  const home = mkdtempSync(join(tmpdir(), "lore-merge-home-"));
  const bin = join(home, ".lore", "bin");

  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".claude"));
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify(oldInstallSettings()),
  );
  copyFileSync(
    "scripts/lore-merge-settings.js",
    join(bin, "lore-merge-settings.js"),
  );
  execFileSync(process.execPath, [join(bin, "lore-merge-settings.js")], {
    env: { PATH: process.env.PATH, HOME: home },
  });
  const written = JSON.parse(
    readFileSync(join(home, ".claude", "settings.json"), "utf8"),
  );

  assert.equal(
    commandsOf(written, "SessionStart").some((command) =>
      command.startsWith("node ~/.lore/bin/lore-merge-settings.js "),
    ),
    true,
  );
  assert.equal(written.statusLine.command, join(bin, "lore-statusline.sh"));
});
