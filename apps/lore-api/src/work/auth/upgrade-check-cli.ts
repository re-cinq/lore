import { reportUpgradeCheck, runUpgradeCheck } from "./upgrade-check.js";

const report = reportUpgradeCheck(
  await runUpgradeCheck({ env: process.env, fetch }),
);

for (const line of report.lines) {
  console.error(line);
}

process.exit(report.exitCode);
