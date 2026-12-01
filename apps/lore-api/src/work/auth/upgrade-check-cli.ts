import { readFileSync } from "node:fs";
import {
  giveUpAccessAfter,
  runSecretCheck,
} from "./upgrade-check-secrets-run.js";
import { reportUpgradeCheck, runUpgradeCheck } from "./upgrade-check.js";

const TOKEN_FILE = "/var/run/secrets/kubernetes.io/serviceaccount/token";

// Both checks always run, so one upgrade attempt names everything that is wrong.
const cluster = {
  env: process.env,
  fetch,
  readToken: () => readFileSync(TOKEN_FILE, "utf8"),
};
const [settings, secrets] = await Promise.all([
  runUpgradeCheck({ env: process.env, fetch }),
  runSecretCheck(cluster),
]);
const report = reportUpgradeCheck({
  problems: [...settings.problems, ...secrets],
  warnings: settings.warnings,
});

for (const line of report.lines) {
  console.error(line);
}

for (const line of await giveUpAccessAfter(report.exitCode, cluster)) {
  console.error(`[lore] ${line}`);
}

process.exit(report.exitCode);
