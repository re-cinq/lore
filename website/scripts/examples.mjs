// The TypeScript examples of the hand-written pages, type-checked against the
// built @re-cinq/lore-sdk (specs/lore-sdk FR-039): an example that calls what
// the package does not have fails the `docs-site` check, naming its page and line.
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { lines } from "./markdown.mjs";

const website = join(dirname(fileURLToPath(import.meta.url)), "..");
const repository = join(website, "..");
const TYPESCRIPT = /^ {0,3}(?:`{3,}|~{3,})\s*(?:ts|typescript)(?:\s.*)?$/;
const CLOSING_FENCE = /^ {0,3}(?:`{3,}|~{3,})\s*$/;
const TSCONFIG = {
  compilerOptions: {
    target: "ES2023",
    lib: ["ES2023"],
    module: "NodeNext",
    moduleResolution: "NodeNext",
    types: ["node"],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
  },
  include: ["*.ts"],
};
const TSC_ERROR = /^(.+?)\.ts\((\d+),\d+\): error TS\d+: (.*)$/;

/** Every fenced `ts` block of a page, whatever attributes follow the language: the line of its first line of code, and the code. */
export function examplesIn(markdown) {
  const examples = [];
  let open = null;

  for (const { line, n, code, inside } of lines(markdown)) {
    if (open && inside) {
      open.code.push(line);
    }

    if (code && !inside) {
      open = TYPESCRIPT.test(line) ? { line: n + 1, code: [] } : null;
      examples.push(...(open ? [open] : []));
    }
  }

  return examples.map((example) => ({
    line: example.line,
    code: withoutClosingFence(example.code).join("\n"),
  }));
}

/** A block's lines without the fence that closes it; a block left open has none. */
function withoutClosingFence(code) {
  return CLOSING_FENCE.test(code.at(-1) ?? "") ? code.slice(0, -1) : code;
}

/** An example as a module of its own, its code on the lines it has on the page, so a compiler's line is the page's line. */
export function moduleOf({ line, code }) {
  return `${"\n".repeat(line - 1)}${code}\nexport {};\n`;
}

/** The compiler's findings as `page:line: message`, for the pages the modules were cut from; its own words when it failed with nothing it can place on a page. */
export function problemsIn(output, pageOf) {
  const placed = output.split("\n").flatMap((found) => {
    const [, file, line, message] = TSC_ERROR.exec(found) ?? [];
    const page = pageOf.get(basename(file ?? ""));

    return page ? [`${page}:${line}: ${message}`] : [];
  });

  return placed.length === 0 && output.trim() ? [output.trim()] : placed;
}

/** The pages a directory holds itself; a folder under it is a build product (the SDK reference) and is not read. */
function pagesIn(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.mdx?$/.test(entry.name))
    .map((entry) => join(directory, entry.name))
    .sort();
}

function compiled(directory) {
  try {
    execFileSync(
      join(repository, "node_modules/.bin/tsc"),
      ["--pretty", "false", "-p", directory],
      { encoding: "utf8", stdio: "pipe" },
    );

    return "";
  } catch (failure) {
    return `${failure.stdout ?? ""}${failure.stderr ?? ""}` || String(failure);
  }
}

/** Type-checks every example of the pages in the directories; answers how many it read and what the compiler refused. */
export function checkExamples(directories) {
  const work = mkdtempSync(join(website, ".examples-"));
  const pageOf = new Map();

  try {
    for (const page of directories.flatMap(pagesIn)) {
      examplesIn(readFileSync(page, "utf8")).forEach((example, index) => {
        const name = `example-${pageOf.size}-${index}`;

        pageOf.set(name, relative(repository, page));
        writeFileSync(join(work, `${name}.ts`), moduleOf(example));
      });
    }
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify(TSCONFIG));
    const output = pageOf.size > 0 ? compiled(work) : "";

    return { examples: pageOf.size, problems: problemsIn(output, pageOf) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
