import { runCleanupCli } from "./cleanup-cli.js";
import { runRollbackCleanup } from "./rollback-cleanup.js";

await runCleanupCli(runRollbackCleanup);
