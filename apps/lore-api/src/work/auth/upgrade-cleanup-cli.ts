import { runCleanupCli } from "./cleanup-cli.js";
import { runUpgradeCleanup } from "./upgrade-cleanup.js";

await runCleanupCli(runUpgradeCleanup);
