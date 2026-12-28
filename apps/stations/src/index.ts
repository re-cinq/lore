// The stations entry: checks the environment, then loads the program. Nothing else is imported here, so a refused start costs one log line and no module of the service.

import { runEntrypoint } from "@re-cinq/lore-shared/lib/process-entry.js";
import { enforceBootEnv } from "./outbound/boot-env.js";

runEntrypoint("stations", async () => {
  enforceBootEnv();

  const { startStations } = await import("./start-stations.js");

  await startStations();
});
