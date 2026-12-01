#!/usr/bin/env node
// The chart compatibility check: an install of the baseline release that
// upgrades to this tree's charts with the values it already has gets the same
// objects, apart from the differences written down in accepted-changes.yaml.
//
// Usage: node scripts/ci/chart-compat/check.mjs --candidate <dir> [--baseline <dir>]
//   --candidate  a directory holding lore-install-*.tgz and lore-databases-*.tgz
//                packaged from this tree (scripts/ci/package-install-chart.sh)
//   --show       the identity of an added object: prints its manifest as the
//                contract holds it, to save under accepted/, and does nothing else
//   --baseline   a directory holding the baseline archives; pulled from the
//                registry when not given. Either way each archive must match
//                the digest pinned in baseline.json, and nothing else is ever
//                used in its place.
// Each fixture renders twice per side: as an install and with --is-upgrade, so
// the upgrade-only branches of the templates are compared too.
// Exit 0 when every fixture renders the accepted contract, 1 otherwise.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { acceptedProblems, additionProblems, judge } from "./accepted.mjs";
import {
  compareContracts,
  contractOf,
  identityOf,
  parseRender,
} from "./contract.mjs";
import { requiredSecretProblems } from "./required-secrets.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");

/** How each chart is installed in the guide: release name and namespace. */
const RELEASES = {
  "lore-install": { release: "lore", namespace: "lore-floor" },
  "lore-platform": { release: "lore", namespace: "lore-floor" },
  "lore-databases": { release: "lore-databases", namespace: "lore-db" },
};

// With --show the manifest is the output; everything else goes to stderr.
const log = (line) =>
  (process.argv.includes("--show") ? console.error : console.log)(
    `[lore] ${line}`,
  );

// The scratch directory, once made. process.exit skips a `finally`, so fail()
// removes it itself.
let work;

function fail(message) {
  console.error(`[lore] ${message}`);

  if (work !== undefined) {
    rmSync(work, { recursive: true, force: true });
  }
  process.exit(1);
}

function option(name) {
  const index = process.argv.indexOf(`--${name}`);

  return index === -1 ? undefined : process.argv[index + 1];
}

function run(command, args) {
  return execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function archiveIn(directory, chart) {
  const matches = readdirSync(directory).filter((file) =>
    new RegExp(`^${chart}-\\d[^/]*\\.tgz$`).test(file),
  );

  if (matches.length !== 1) {
    fail(
      `${directory} holds ${matches.length} archives of ${chart}; exactly one is needed`,
    );
  }

  return join(directory, matches[0]);
}

/** Unpacks the two archives of one side; lore-platform is the copy inside lore-install. */
function unpack(directory, into) {
  mkdirSync(into, { recursive: true });

  for (const chart of ["lore-install", "lore-databases"]) {
    run("tar", ["-xzf", archiveIn(directory, chart), "-C", into]);
  }
  const bundled = join(into, "lore-install", "charts");
  const platform = join(bundled, "lore-platform");

  if (!existsSync(join(platform, "Chart.yaml"))) {
    const packed = readdirSync(bundled).find((file) =>
      /^lore-platform-\d[^/]*\.tgz$/.test(file),
    );

    if (packed === undefined) {
      fail(
        `${directory}: the lore-install archive holds no lore-platform chart`,
      );
    }
    run("tar", ["-xzf", join(bundled, packed), "-C", bundled]);
  }

  return {
    "lore-install": join(into, "lore-install"),
    "lore-databases": join(into, "lore-databases"),
    "lore-platform": platform,
  };
}

function baselineArchives(pinned, given, work) {
  const directory = given ? resolve(given) : join(work, "baseline-archives");

  if (!given) {
    mkdirSync(directory);

    for (const chart of Object.keys(pinned.archives)) {
      try {
        run("helm", [
          "pull",
          `${pinned.registry}/${chart}`,
          "--version",
          pinned.version,
          "--destination",
          directory,
        ]);
      } catch (error) {
        fail(
          `could not pull ${chart} ${pinned.version} from ${pinned.registry}: ${String(error.stderr || error.message).trim()}`,
        );
      }
    }
  }

  for (const [chart, digest] of Object.entries(pinned.archives)) {
    const found = createHash("sha256")
      .update(readFileSync(archiveIn(directory, chart)))
      .digest("hex");

    if (found !== digest) {
      fail(
        `the ${chart} ${pinned.version} archive is sha256:${found}; baseline.json pins sha256:${digest}`,
      );
    }
  }

  return directory;
}

function valuesFiles(fixture, baselineCharts, work) {
  return fixture.values.map((entry) => {
    if (!entry.startsWith("example:")) {
      return join(HERE, entry);
    }
    const example = join(
      baselineCharts["lore-install"],
      entry.slice("example:".length),
    );
    const filled = join(
      work,
      `${fixture.name}.${entry.slice("example:".length)}`,
    );

    run("bash", [
      join(REPO, "scripts/ci/fill-example-placeholders.sh"),
      example,
      filled,
    ]);

    return filled;
  });
}

/** upgrade renders as `helm upgrade` would, so `.Release.IsUpgrade` branches appear. */
function render(chart, kind, values, upgrade = false) {
  const { release, namespace } = RELEASES[kind];
  const args = [
    "template",
    release,
    chart,
    "--namespace",
    namespace,
    "--include-crds",
    ...(upgrade ? ["--is-upgrade"] : []),
    ...values.flatMap((file) => ["-f", file]),
  ];

  return parseRender(run("helm", args));
}

/** The whole-object additions of one comparison that are unsafe whatever their reason. */
function unsafeAdditions(differences, objects, renderAgain) {
  const added = differences.filter(
    (difference) => difference.change === "added" && difference.path === "",
  );

  if (added.length === 0) {
    return [];
  }
  const again = added.some((difference) => / Secret /.test(difference.object))
    ? renderAgain()
    : [];
  const find = (list, identity) =>
    list.find((object) => identityOf(object) === identity);

  return added.flatMap((difference) =>
    additionProblems(
      find(objects, difference.object),
      objects,
      find(again, difference.object),
    ).map((problem) => `${difference.object}: ${problem}`),
  );
}

function show(value) {
  const text = JSON.stringify(value);

  return text === undefined
    ? ""
    : text.length > 160
      ? `${text.slice(0, 160)}…`
      : text;
}

function describe(difference) {
  const where = difference.path === "" ? "the whole object" : difference.path;

  if (difference.change === "changed" || difference.change === "reordered") {
    return `${difference.object}: ${where} ${difference.change} from ${show(difference.before)} to ${show(difference.after)}`;
  }
  const place =
    difference.index === undefined ? "" : ` at place ${difference.index}`;
  const value =
    difference.path === ""
      ? ""
      : ` ${show(difference.before ?? difference.after)}`;

  return `${difference.object}: ${where} ${difference.change}${place}${value}`;
}

const candidateDirectory = option("candidate");

if (!candidateDirectory) {
  fail(
    "usage: check.mjs --candidate <dir with the packaged charts> [--baseline <dir>]",
  );
}

const pinned = JSON.parse(readFileSync(join(HERE, "baseline.json"), "utf8"));
const fixtures = parse(readFileSync(join(HERE, "fixtures.yaml"), "utf8"));
const accepted = (
  parse(readFileSync(join(HERE, "accepted-changes.yaml"), "utf8")) ?? []
).map((entry) =>
  typeof entry?.afterFile === "string"
    ? {
        ...entry,
        after: parse(readFileSync(join(HERE, entry.afterFile), "utf8")),
      }
    : entry,
);
const showing = option("show");

const problems = acceptedProblems(
  accepted,
  fixtures.map((fixture) => fixture.name),
);

if (problems.length > 0) {
  fail(`accepted-changes.yaml: ${problems.join("; ")}`);
}

work = mkdtempSync(join(tmpdir(), "lore-chart-compat-"));
let failures = 0;
let shownManifest;

try {
  log(`helm ${run("helm", ["version", "--short"]).trim()}`);
  const baselineCharts = unpack(
    baselineArchives(pinned, option("baseline"), work),
    join(work, "baseline"),
  );
  const candidateCharts = unpack(
    resolve(candidateDirectory),
    join(work, "candidate"),
  );

  for (const fixture of fixtures) {
    let values;
    // An install and an upgrade of the same values: the upgrade-only branches
    // of the templates (.Release.IsUpgrade) render only in the second.
    const renderCandidate = (upgrade) => () =>
      render(candidateCharts[fixture.chart], fixture.chart, values, upgrade);
    let before;
    let differences;
    let unsafe;
    const failedRender = (what, error) => {
      failures += 1;
      const reason = String(error.stderr || error.message).trim();
      const tail = reason.split("\n").slice(-3).join(" ");

      log(`FAIL ${fixture.name}: ${what}: ${tail}`);
    };

    try {
      values = valuesFiles(fixture, baselineCharts, work);
      differences = [];
      unsafe = [];

      for (const upgrade of [false, true]) {
        const mode = upgrade ? "--is-upgrade " : "";
        const contract = contractOf(
          render(baselineCharts[fixture.chart], fixture.chart, values, upgrade),
        );
        const objects = renderCandidate(upgrade)();

        if (!upgrade) {
          before = contract;
        }

        if (contract.size === 0) {
          break;
        }
        const found = compareContracts(contract, contractOf(objects));

        // The pre-upgrade check must read every Secret this render's pods
        // cannot start without, or an upgrade stops lore-api and cannot start it.
        for (const problem of upgrade
          ? requiredSecretProblems(objects, RELEASES[fixture.chart].namespace)
          : []) {
          if (!unsafe.includes(problem)) {
            unsafe.push(problem);
          }
        }

        for (const difference of found) {
          if (
            !differences.some(
              (seen) => JSON.stringify(seen) === JSON.stringify(difference),
            )
          ) {
            differences.push(difference);
          }
        }

        try {
          for (const problem of unsafeAdditions(
            found,
            objects,
            renderCandidate(upgrade),
          )) {
            const text = `${mode}${problem}`;

            if (!unsafe.includes(text)) {
              unsafe.push(text);
            }
          }
        } catch (error) {
          throw Object.assign(error, { second: true });
        }
      }
    } catch (error) {
      failedRender(
        error.second ? "did not render a second time" : "did not render",
        error,
      );
      continue;
    }

    if (before.size === 0) {
      failures += 1;
      log(
        `FAIL ${fixture.name}: the baseline renders no object, so the fixture proves nothing`,
      );
      continue;
    }
    const { unexpected, stale } = judge(differences, accepted, fixture.name);

    if (showing !== undefined) {
      const shown = differences.find(
        (difference) =>
          difference.object === showing &&
          difference.change === "added" &&
          difference.path === "",
      );

      if (shown !== undefined) {
        shownManifest = stringify(shown.after);
        break;
      }
      continue;
    }

    if (unexpected.length === 0 && stale.length === 0 && unsafe.length === 0) {
      log(
        `ok   ${fixture.name}: ${before.size} objects, ${differences.length} accepted difference(s)`,
      );
      continue;
    }
    failures += 1;
    log(`FAIL ${fixture.name}`);

    for (const difference of unexpected) {
      log(`       not accepted: ${describe(difference)}`);
    }

    for (const problem of unsafe) {
      log(`       unsafe addition: ${problem}`);
    }

    for (const entry of stale) {
      log(`       accepted but not found: ${describe({ path: "", ...entry })}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (showing !== undefined) {
  if (shownManifest === undefined) {
    fail(`no fixture adds ${showing}`);
  }
  process.stdout.write(shownManifest);
  process.exit(0);
}

if (failures > 0) {
  log(
    `${failures} of ${fixtures.length} fixtures differ from the ${pinned.version} contract.`,
  );
  log(
    "An upgrade must not change what an install already has. If the change is meant,",
  );
  log(
    "write it down in scripts/ci/chart-compat/accepted-changes.yaml with its reason.",
  );
  process.exit(1);
}
log(`all ${fixtures.length} fixtures render the ${pinned.version} contract`);
