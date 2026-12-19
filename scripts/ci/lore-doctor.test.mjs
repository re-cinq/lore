import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const doctor = new URL("../lore-doctor.sh", import.meta.url).pathname;

function doctorWithNode(version) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-"));

  try {
    const bin = join(root, "bin");
    const home = join(root, "home");

    mkdirSync(bin);
    mkdirSync(home);
    writeFileSync(join(bin, "node"), `#!/bin/sh\necho "v${version}"\n`, {
      mode: 0o755,
    });

    return spawnSync("bash", [doctor], {
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home },
    }).stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// lore:validates specs/npx-install/spec.md#FR-026
test("names Node on a failing line when it is older than 22, and passes at 22", () => {
  assert.match(doctorWithNode("20.18.0"), /✗.*Node.*20\.18\.0/);
  assert.match(doctorWithNode("22.1.0"), /✓.*Node/);
});

function doctorWithRegistered(env) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-"));

  try {
    const home = join(root, "home");

    mkdirSync(home);
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { "lore-context": { env } } }),
    );

    return spawnSync("bash", [doctor], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home },
    }).stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// lore:validates specs/npx-install/spec.md#FR-026
test("names a registered LORE_NODE or LORE_NPX path that does not exist", () => {
  const out = doctorWithRegistered({
    LORE_NODE: process.execPath,
    LORE_NPX: "/nonexistent/npx",
  });

  assert.match(out, /✗.*LORE_NPX.*\/nonexistent\/npx/);
  assert.match(out, /✓.*LORE_NODE/);
});

function doctorWithRegistry(registry) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-"));

  try {
    const bin = join(root, "bin");
    const home = join(root, "home");

    mkdirSync(bin);
    mkdirSync(home);
    writeFileSync(join(bin, "npm"), `#!/bin/sh\necho "${registry}"\n`, {
      mode: 0o755,
    });

    return spawnSync("bash", [doctor], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: home },
    }).stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// lore:validates specs/npx-install/spec.md#FR-026
test("names a non-npmjs @re-cinq registry and passes when unset or npmjs.org", () => {
  assert.match(
    doctorWithRegistry("https://npm.corp.example/"),
    /✗.*@re-cinq.*https:\/\/npm\.corp\.example\//,
  );
  assert.match(doctorWithRegistry("undefined"), /✓.*@re-cinq/);
  assert.match(
    doctorWithRegistry("https://registry.npmjs.org/"),
    /✓.*@re-cinq/,
  );
});

function doctorWithVersions(installed, adapter) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-"));

  try {
    const bin = join(root, "bin");
    const home = join(root, "home");

    mkdirSync(bin);
    mkdirSync(join(home, ".lore"), { recursive: true });
    writeFileSync(
      join(home, ".lore", "installed.json"),
      JSON.stringify({ version: installed }),
    );
    writeFileSync(
      join(bin, "npm"),
      `#!/bin/sh\ncase " $* " in *" view "*) echo "${adapter}";; *) echo undefined;; esac\n`,
      { mode: 0o755 },
    );

    return spawnSync("bash", [doctor], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: home },
    }).stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// lore:validates specs/npx-install/spec.md#FR-026
test("fails when installed.json version differs from the adapter's, passes when equal", () => {
  assert.match(doctorWithVersions("2.3.0", "2.4.0"), /✗.*2\.3\.0.*2\.4\.0/);
  assert.match(doctorWithVersions("2.4.0", "2.4.0"), /✓.*2\.4\.0/);
});

function doctorWithOldCheckout(exists) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-"));

  try {
    const home = join(root, "home");

    mkdirSync(home);

    if (exists) {
      mkdirSync(join(home, ".re-cinq", "lore"), { recursive: true });
    }

    return spawnSync("bash", [doctor], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home },
    }).stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// lore:validates specs/npx-install/spec.md#FR-026
test("says an old ~/.re-cinq/lore can be deleted only when it exists", () => {
  assert.match(doctorWithOldCheckout(true), /\.re-cinq\/lore can be deleted/);
  assert.doesNotMatch(doctorWithOldCheckout(false), /can be deleted/);
});

function doctorWithFakes({
  npm = null,
  node = null,
  claudeEnv = null,
  installed = null,
}) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-"));

  try {
    const bin = join(root, "bin");
    const home = join(root, "home");

    mkdirSync(bin);
    mkdirSync(home);

    if (npm !== null) {
      writeFileSync(join(bin, "npm"), npm, { mode: 0o755 });
    }

    if (node !== null) {
      writeFileSync(join(bin, "node"), node, { mode: 0o755 });
    }

    if (claudeEnv !== null) {
      writeFileSync(
        join(home, ".claude.json"),
        JSON.stringify({
          mcpServers: { "lore-context": { env: claudeEnv(root) } },
        }),
      );
    }

    if (installed !== null) {
      mkdirSync(join(home, ".lore"));
      writeFileSync(join(home, ".lore", "installed.json"), installed);
    }

    return spawnSync("bash", [doctor], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: home },
    }).stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// lore:validates specs/npx-install/spec.md#FR-026
test("does not pass the @re-cinq registry when npm config get itself fails", () => {
  const out = doctorWithFakes({
    npm: `#!/bin/sh\necho "npm ERR! config broken" >&2\nexit 1\n`,
  });

  assert.doesNotMatch(out, /✓.*@re-cinq/);
  assert.match(out, /✗.*@re-cinq/);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("names a registered LORE_NODE that is a directory, not a node binary", () => {
  const out = doctorWithFakes({ claudeEnv: (root) => ({ LORE_NODE: root }) });

  assert.doesNotMatch(out, /✓.*LORE_NODE/);
  assert.match(out, /✗.*LORE_NODE/);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("names a @re-cinq registry that only starts with registry.npmjs.org", () => {
  const out = doctorWithFakes({
    npm: `#!/bin/sh\necho "https://registry.npmjs.org.evil.example/"\n`,
  });

  assert.doesNotMatch(out, /✓.*@re-cinq/);
  assert.match(out, /✗.*@re-cinq.*registry\.npmjs\.org\.evil\.example/);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("fails naming Node when node -v answers something that is not a version", () => {
  const out = doctorWithFakes({ node: `#!/bin/sh\necho "vgarbage"\n` });

  assert.doesNotMatch(out, /✓.*Node/);
  assert.match(out, /✗.*Node/);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("does not stay silent when npm view cannot name the adapter's version", () => {
  const out = doctorWithFakes({
    npm: `#!/bin/sh\ncase " $* " in *" view "*) echo "npm ERR! ETIMEDOUT" >&2; exit 1;; *) echo undefined;; esac\n`,
    installed: JSON.stringify({ version: "2.3.0" }),
  });

  assert.match(out, /✗.*(version|installed\.json)/i);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("fails naming Node when node -v itself errors", () => {
  const out = doctorWithFakes({
    node: `#!/bin/sh\necho "node: cannot execute" >&2\nexit 1\n`,
  });

  assert.doesNotMatch(out, /✓.*Node/);
  assert.match(out, /✗.*Node/);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("fails when installed.json is not JSON rather than skipping the version check", () => {
  const out = doctorWithFakes({
    npm: `#!/bin/sh\ncase " $* " in *" view "*) echo "2.4.0";; *) echo undefined;; esac\n`,
    installed: "{ not json",
  });

  assert.doesNotMatch(out, /✓.*Installed version/);
  assert.match(out, /✗.*installed\.json/);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("names a registered LORE_NPX that exists but is not executable", () => {
  const out = doctorWithFakes({
    claudeEnv: (root) => {
      const npx = join(root, "npx-not-exec");

      writeFileSync(npx, "#!/bin/sh\n", { mode: 0o644 });

      return { LORE_NPX: npx };
    },
  });

  assert.doesNotMatch(out, /✓.*LORE_NPX/);
  assert.match(out, /✗.*LORE_NPX.*npx-not-exec/);
});

function doctorAgainstApiNaming(installed, oldest) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-"));

  try {
    const bin = join(root, "bin");
    const home = join(root, "home");
    const header = oldest ? `X-Lore-Oldest-Adapter: ${oldest}\\r\\n` : "";

    mkdirSync(bin);
    mkdirSync(join(home, ".lore"), { recursive: true });
    writeFileSync(
      join(home, ".lore", "installed.json"),
      JSON.stringify({ version: installed }),
    );
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/sh\ncase " $* " in *" -D "*) printf 'HTTP/1.1 401 Unauthorized\\r\\n${header}\\r\\n';; esac\n`,
      { mode: 0o755 },
    );

    return spawnSync("bash", [doctor], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: home,
        LORE_API_URL: "https://lore-api.example.test",
      },
    }).stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// lore:validates specs/npx-install/spec.md#FR-034
test("fails with the adapter-too-old line when installed 2.3.0 is below the oldest 2.4.0 a 401 names", () => {
  assert.match(
    doctorAgainstApiNaming("2.3.0", "2.4.0"),
    /✗ {2}Lore adapter 2\.3\.0 is older than 2\.4\.0, the oldest release this server serves: run `npx -y @re-cinq\/lore-mcp@latest setup`, or `setup --local <checkout>` from a checkout of Lore\./,
  );
});

// lore:validates specs/npx-install/spec.md#FR-034
test("does not fail the oldest-adapter check for installed 2.4.0, equal to the oldest", () => {
  assert.doesNotMatch(
    doctorAgainstApiNaming("2.4.0", "2.4.0"),
    /is older than/,
  );
});

// lore:validates specs/npx-install/spec.md#FR-034
test("does not fail the oldest-adapter check for installed 0.0.0-dev", () => {
  assert.doesNotMatch(
    doctorAgainstApiNaming("0.0.0-dev", "2.4.0"),
    /is older than/,
  );
});

// lore:validates specs/npx-install/spec.md#FR-034
test("says nothing about an oldest release when the API sends no header", () => {
  assert.doesNotMatch(doctorAgainstApiNaming("2.3.0", ""), /is older than/);
});
