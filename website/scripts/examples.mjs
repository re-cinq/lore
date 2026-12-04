// The TypeScript examples of the hand-written pages, type-checked against the
// built @re-cinq/lore-sdk (specs/lore-sdk FR-039): an example that calls what
// the package does not have fails the `docs-site` check, naming its page and line.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { lines } from "./markdown.mjs";

const website = join(dirname(fileURLToPath(import.meta.url)), "..");
const repository = join(website, "..");
const TYPESCRIPT = /^ {0,3}(?:`{3,}|~{3,})\s*(?:ts|typescript)(?:\s+(.*))?$/;
const TITLE = /\btitle="([^"]*)"/;
const FILE_IN_FOLDER = /^(?!.*\.\.)[\w-][\w./-]*\.ts$/;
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
  include: ["**/*.ts"],
};
const { normalize } = posix;
const TSC_ERROR = /^(.+?)\.ts\((\d+),\d+\): error TS\d+: (.*)$/;

/** Every fenced `ts` block of a page: the line of its first line of code, the code, and the file its fence names with `title="…"`, if any. */
export function examplesIn(markdown) {
  const examples = [];
  let open = null;

  for (const { line, n, code, inside } of lines(markdown)) {
    if (open && inside) {
      open.code.push(line);
    }

    if (code && !inside) {
      open = opened(line, n);
      examples.push(...(open ? [open] : []));
    }
  }

  return examples.map(({ code, ...example }) => ({
    ...example,
    code: withoutClosingFence(code).join("\n"),
  }));
}

function opened(line, n) {
  const [fence, meta = ""] = TYPESCRIPT.exec(line) ?? [];
  const [, file] = TITLE.exec(meta) ?? [];

  return fence ? { line: n + 1, code: [], ...(file ? { file } : {}) } : null;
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
    const page = pageOf.get(`${file}.ts`);

    return page ? [`${page}:${line}: ${message}`] : [];
  });

  return placed.length === 0 && output.trim() ? [output.trim()] : placed;
}

/** Where each example of a page is written, under the page's own folder, so the files a page names import each other; a name that leaves the folder, or is used twice, is a problem and is not written. */
export function placed(page, folder, examples) {
  const files = new Map();
  const problems = [];

  examples.forEach((example, index) => {
    const file = normalize(example.file ?? `example-${index}.ts`);
    const refusal = refusalOf(example.file ?? file, file, files);

    if (refusal) {
      problems.push(`${page}:${example.line - 1}: ${refusal}`);

      return;
    }
    files.set(file, { path: `${folder}/${file}`, text: moduleOf(example) });
  });

  return { files: [...files.values()], problems };
}

/** Why an example cannot be written at its name: the name as the page spells it, and as one spelling of the file, so `src/./a.ts` is `src/a.ts`. */
function refusalOf(title, file, files) {
  if (!FILE_IN_FOLDER.test(title)) {
    return `an example's title must be a .ts file inside the example's folder: ${title}`;
  }

  if (files.has(file)) {
    return `two examples of this page are named ${file}`;
  }
  const clash = [...files.keys()].find(
    (other) => other.startsWith(`${file}/`) || file.startsWith(`${other}/`),
  );

  return clash
    ? `an example cannot be both a file and a folder: ${file} and ${clash}`
    : null;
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
      ["--pretty", "false", "-p", "."],
      { cwd: directory, encoding: "utf8", stdio: "pipe" },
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
  const misnamed = [];

  try {
    directories.flatMap(pagesIn).forEach((page, index) => {
      const name = relative(repository, page);
      const examples = examplesIn(readFileSync(page, "utf8"));
      const { files, problems } = placed(name, `page-${index}`, examples);

      misnamed.push(...problems);

      for (const { path, text } of files) {
        pageOf.set(path, name);
        mkdirSync(dirname(join(work, path)), { recursive: true });
        writeFileSync(join(work, path), text);
      }
    });
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify(TSCONFIG));
    const output = pageOf.size > 0 ? compiled(work) : "";

    return {
      examples: pageOf.size,
      problems: [...misnamed, ...problemsIn(output, pageOf)],
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
