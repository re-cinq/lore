import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installPackageFiles } from "./install-files.js";
import { refreshInstalledFiles } from "./refresh.js";
import { writeFiles } from "./test-files.js";

const OLD = { version: "2.3.0", commit: "old1234" };
const NEW = { version: "2.4.0", commit: "new5678" };
const RELEASE_2_3: Record<string, string> = {
  "bin/lore-mcp": "#!/bin/bash\necho launcher 2.3.0\n",
  "bin/lore-retired.sh": "#!/bin/bash\necho retired\n",
  "skills/lore-help/SKILL.md": "# lore-help 2.3.0\n",
  "skills/lore-old/SKILL.md": "# lore-old 2.3.0\n",
};
const RELEASE_2_4: Record<string, string> = {
  "bin/lore-mcp": "#!/bin/bash\necho launcher 2.4.0\n",
  "bin/lore-statusline.sh": "#!/bin/bash\necho statusline 2.4.0\n",
  "skills/lore-help/SKILL.md": "# lore-help 2.4.0\n",
  "skills/lore-pr/SKILL.md": "# lore-pr 2.4.0\n",
};

describe("the refresh at the adapter's start", () => {
  let root: string;
  let home: string;
  let logged: string[];

  function assetsOf(name: string, files: Record<string, string>): string {
    const assets = join(root, name);

    writeFiles(assets, files);

    return assets;
  }

  function inHome(path: string): string {
    return join(home, path);
  }

  function read(path: string): string {
    return readFileSync(inHome(path), "utf8");
  }

  function record(): Record<string, unknown> {
    return JSON.parse(read(".lore/installed.json")) as Record<string, unknown>;
  }

  function refresh(build: typeof NEW | null = NEW, assets = "release-2.4") {
    refreshInstalledFiles({ home, assets: join(root, assets) }, build, (line) =>
      logged.push(line),
    );
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lore-refresh-"));
    home = join(root, "home");
    logged = [];
    assetsOf("release-2.4", RELEASE_2_4);
    installPackageFiles(
      { home, assets: assetsOf("release-2.3", RELEASE_2_3) },
      OLD,
    );
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("rewrites the scripts and skills of 2.3.0 with those of 2.4.0 and records 2.4.0", () => {
    refresh();

    expect([
      read(".lore/bin/lore-mcp"),
      read(".claude/skills/lore-help/SKILL.md"),
    ]).toEqual(["#!/bin/bash\necho launcher 2.4.0\n", "# lore-help 2.4.0\n"]);
    expect(record()).toMatchObject({
      version: "2.4.0",
      commit: "new5678",
      skills: ["lore-help", "lore-pr"],
      bin: ["lore-mcp", "lore-statusline.sh"],
    });
    expect(logged).toEqual([
      "[lore] Lore's scripts and skills went from release 2.3.0 to 2.4.0",
    ]);
  });

  it("writes the new script lore-statusline.sh as an executable", () => {
    refresh();

    expect(statSync(inHome(".lore/bin/lore-statusline.sh")).mode & 0o777).toBe(
      0o755,
    );
  });

  it("rewrites the files back to 2.3.0 when the adapter that starts is older than the record", () => {
    refresh();
    refresh(OLD, "release-2.3");

    expect(read(".lore/bin/lore-mcp")).toBe(
      "#!/bin/bash\necho launcher 2.3.0\n",
    );
    expect(record()).toMatchObject({
      version: "2.3.0",
      skills: ["lore-help", "lore-old"],
    });
    expect(existsSync(inHome(".claude/skills/lore-pr"))).toBe(false);
  });

  it("deletes lore-old and lore-retired.sh, which 2.3.0 installed and 2.4.0 no longer ships", () => {
    refresh();

    expect(existsSync(inHome(".claude/skills/lore-old"))).toBe(false);
    expect(readdirSync(inHome(".lore/bin")).sort()).toEqual([
      "lore-mcp",
      "lore-statusline.sh",
    ]);
  });

  it("leaves my-skill and my-script.sh, which installed.json does not list", () => {
    mkdirSync(inHome(".claude/skills/my-skill"));
    writeFileSync(inHome(".claude/skills/my-skill/SKILL.md"), "# mine\n");
    writeFileSync(inHome(".lore/bin/my-script.sh"), "mine\n");

    refresh();

    expect(read(".claude/skills/my-skill/SKILL.md")).toBe("# mine\n");
    expect(read(".lore/bin/my-script.sh")).toBe("mine\n");
  });

  it("logs lore-help, which was edited and is overwritten, and lore-old, which was edited and is deleted", () => {
    writeFileSync(inHome(".claude/skills/lore-help/SKILL.md"), "# my edit\n");
    writeFileSync(inHome(".claude/skills/lore-old/notes.md"), "my notes\n");

    refresh();

    expect(logged).toEqual([
      "[lore] Skill lore-help was edited on this laptop; release 2.4.0 overwrote it",
      "[lore] Skill lore-old was edited on this laptop; release 2.4.0 no longer ships it and it was deleted",
      "[lore] Lore's scripts and skills went from release 2.3.0 to 2.4.0",
    ]);
    expect(read(".claude/skills/lore-help/SKILL.md")).toBe(
      "# lore-help 2.4.0\n",
    );
  });

  it("writes nothing when the record already says 2.4.0", () => {
    refresh();
    writeFileSync(inHome(".lore/bin/lore-mcp"), "touched\n");
    logged = [];

    refresh();

    expect(read(".lore/bin/lore-mcp")).toBe("touched\n");
    expect(logged).toEqual([]);
  });

  it("writes nothing on a laptop with no installed.json, an install from a checkout", () => {
    rmSync(inHome(".lore/installed.json"));

    refresh();

    expect(read(".lore/bin/lore-mcp")).toBe(
      "#!/bin/bash\necho launcher 2.3.0\n",
    );
    expect(existsSync(inHome(".lore/installed.json"))).toBe(false);
  });

  it.each([null, { version: "0.0.0-dev", commit: "abc1234" }])(
    "writes nothing when the adapter is no release: %j",
    (build) => {
      refresh(build);

      expect(record()).toMatchObject({ version: "2.3.0" });
      expect(logged).toEqual([]);
    },
  );

  it("writes nothing when the adapter has no assets folder beside it", () => {
    refresh(NEW, "no-such-package");

    expect(record()).toMatchObject({ version: "2.3.0" });
    expect(read(".claude/skills/lore-old/SKILL.md")).toBe("# lore-old 2.3.0\n");
  });

  it("installs 2.4.0 over an installed.json that is not JSON, and deletes nothing it cannot name", () => {
    writeFileSync(inHome(".lore/installed.json"), "{ not json");

    refresh();

    expect(record()).toMatchObject({ version: "2.4.0" });
    expect(read(".claude/skills/lore-old/SKILL.md")).toBe("# lore-old 2.3.0\n");
  });

  it("deletes nothing for the listed names ../../keep and .., which are no skill folders", () => {
    mkdirSync(join(root, "keep"));
    writeFileSync(join(root, "keep/file"), "kept\n");
    writeFileSync(
      inHome(".lore/installed.json"),
      JSON.stringify({
        ...OLD,
        skills: ["../../keep", "..", "lore-old"],
        bin: ["../installed.json", "."],
      }),
    );

    refresh();

    expect(readFileSync(join(root, "keep/file"), "utf8")).toBe("kept\n");
    expect(existsSync(inHome(".claude/skills/lore-old"))).toBe(false);
    expect(record()).toMatchObject({ version: "2.4.0" });
  });

  it("logs the cause and does not throw when ~/.lore/bin cannot be written", () => {
    chmodSync(inHome(".lore/bin"), 0o555);

    refresh();
    chmodSync(inHome(".lore/bin"), 0o755);

    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(
      /^\[lore\] Could not refresh Lore's scripts and skills to release 2\.4\.0: EACCES/,
    );
    expect(record()).toMatchObject({ version: "2.3.0" });
  });

  it("neither deletes the unfinished file of an adapter that still runs, nor reads it as an edit", () => {
    const unfinished = `.claude/skills/lore-help/SKILL.md.${String(process.ppid)}.tmp`;

    writeFileSync(inHome(unfinished), "# lore-help 2.4");
    refresh();

    expect(read(unfinished)).toBe("# lore-help 2.4");
    expect(logged).toEqual([
      "[lore] Lore's scripts and skills went from release 2.3.0 to 2.4.0",
    ]);
  });

  it("deletes the unfinished file an adapter that no longer runs left behind, and reports no edit", () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const leftBehind = `.claude/skills/lore-help/SKILL.md.${String(gone)}.tmp`;

    writeFileSync(inHome(leftBehind), "# lore-help 2.");
    refresh();

    expect(existsSync(inHome(leftBehind))).toBe(false);
    expect(logged).toEqual([
      "[lore] Lore's scripts and skills went from release 2.3.0 to 2.4.0",
    ]);
  });

  it("reports no skill as edited at the start after a refresh that stopped once the skills were written", () => {
    chmodSync(inHome(".lore/bin"), 0o555);
    refresh();
    chmodSync(inHome(".lore/bin"), 0o755);
    logged = [];

    refresh();

    expect(logged).toEqual([
      "[lore] Lore's scripts and skills went from release 2.3.0 to 2.4.0",
    ]);
    expect(record()).toMatchObject({ version: "2.4.0" });
  });

  it("keeps the record of 2.3.0 when lore-old cannot be deleted, and deletes it at the next start", () => {
    assetsOf("without-lore-old", {
      "bin/lore-mcp": "#!/bin/bash\necho launcher 2.4.0\n",
      "bin/lore-retired.sh": "#!/bin/bash\necho retired\n",
      "skills/lore-help/SKILL.md": "# lore-help 2.4.0\n",
    });
    chmodSync(inHome(".claude/skills"), 0o555);
    refresh(NEW, "without-lore-old");
    chmodSync(inHome(".claude/skills"), 0o755);

    expect(record()).toMatchObject({ version: "2.3.0" });
    expect(logged[0]).toMatch(/^\[lore\] Could not refresh .* 2\.4\.0: EACCES/);

    refresh(NEW, "without-lore-old");

    expect([
      existsSync(inHome(".claude/skills/lore-old")),
      record().version,
    ]).toEqual([false, "2.4.0"]);
  });

  it("reports no skill as edited when installed.json holds no digests, the record of an earlier setup, and records them", () => {
    writeFileSync(
      inHome(".lore/installed.json"),
      JSON.stringify({ ...record(), digests: undefined }),
    );
    writeFileSync(inHome(".claude/skills/lore-help/SKILL.md"), "# my edit\n");

    refresh();

    expect(logged).toEqual([
      "[lore] Lore's scripts and skills went from release 2.3.0 to 2.4.0",
    ]);
    expect(record()).toMatchObject({
      digests: {
        "lore-help": expect.stringMatching(/^[0-9a-f]{64}$/),
        "lore-pr": expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
  });

  it("logs the move as from release unknown when installed.json is not JSON", () => {
    writeFileSync(inHome(".lore/installed.json"), "{ not json");

    refresh();

    expect(logged).toEqual([
      "[lore] Lore's scripts and skills went from release unknown to 2.4.0",
    ]);
  });

  it("puts new files at ~/.lore/bin/lore-mcp and lore-help/SKILL.md instead of writing into those a hook may be reading", () => {
    const paths = [".lore/bin/lore-mcp", ".claude/skills/lore-help/SKILL.md"];
    const before = paths.map((path) => statSync(inHome(path)).ino);

    refresh();

    const after = paths.map((path) => statSync(inHome(path)).ino);

    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });

  it("leaves whole files and no .tmp file when two adapters refresh at once", async () => {
    const runner = resolve(import.meta.dirname, "refresh-runner.fixture.ts");
    const started = [0, 1].map(
      () =>
        new Promise<number | null>((done) => {
          spawn(
            process.execPath,
            ["--import", "tsx", runner, home, join(root, "release-2.4")],
            { stdio: "ignore" },
          ).on("exit", done);
        }),
    );

    expect(await Promise.all(started)).toEqual([0, 0]);
    expect([
      read(".lore/bin/lore-mcp"),
      read(".claude/skills/lore-pr/SKILL.md"),
    ]).toEqual(["#!/bin/bash\necho launcher 2.4.0\n", "# lore-pr 2.4.0\n"]);
    expect(
      readdirSync(home, { recursive: true, encoding: "utf8" }).filter((file) =>
        file.endsWith(".tmp"),
      ),
    ).toEqual([]);
  });
});
