import { runUpgradeCheck } from "./upgrade-check.js";

const { problems } = await runUpgradeCheck({ env: process.env, fetch });

for (const problem of problems) {
  console.error(`[lore] ${problem}`);
}

process.exit(problems.length > 0 ? 1 : 0);
