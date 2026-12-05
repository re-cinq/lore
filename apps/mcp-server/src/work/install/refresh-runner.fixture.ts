import { refreshInstalledFiles } from "./refresh.js";

const [home, assets] = process.argv.slice(2);
const failures: string[] = [];

for (let round = 0; round < 40; round += 1) {
  refreshInstalledFiles(
    { home, assets },
    { version: `2.4.${String(round % 2)}`, commit: "new5678" },
    (line) => {
      if (line.includes("Could not")) {
        failures.push(line);
      }
    },
  );
}
console.error(failures.join("\n"));
process.exitCode = failures.length > 0 ? 1 : 0;
