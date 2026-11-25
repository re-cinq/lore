/** Per-repo test-command manifest (.lore/test-commands.yml or settings); declares list/run for test discovery. */

export type CoverageFormat = "lcov" | "cobertura" | "json";

// eslint-disable-next-line re-lint/no-row-types-outside-models -- shape of the on-disk .lore/test-commands.yml, not a table
export interface TestCommandManifest {
  list?: string;
  list_files?: string;
  run: string;
  coverage_format?: CoverageFormat;
  cwd: string;
  path_prefix_strip: string;
  run_all_when?: string[];
  test_dirs?: Record<string, string>;
}

export function parseTestCommandManifest(raw: unknown): TestCommandManifest[] {
  const entries = Array.isArray(raw) ? raw : [raw];

  return entries
    .map(normalizeEntry)
    .filter((entry): entry is TestCommandManifest => entry !== null);
}

/** Resolve manifest from settings (win) or .lore/test-commands.yml file; null → pattern detection fallback. */
export function resolveTestCommandManifest(sources: {
  settings?: unknown;
  file?: unknown;
}): TestCommandManifest[] | null {
  if (!isManifestDeclared(sources)) {
    return null;
  }

  return parseTestCommandManifest(sources.settings ?? sources.file);
}

/** True when either declaration site supplies a manifest (file or settings non-null). */
export function isManifestDeclared(sources: {
  file?: unknown;
  settings?: unknown;
}): boolean {
  return (sources.settings ?? sources.file) != null;
}

export type TestInterfaceCheck =
  { status: "configured" } | { status: "scaffold"; files: string[] };

const WORKFLOW_FILE = ".github/workflows/lore-tests.yml";

/** Onboard-time: scaffold interface files if no manifest declared; otherwise already configured. */
export function decideTestInterfaceCheck(sources: {
  manifestFileDeclared: boolean;
  workflowFileDeclared?: boolean;
  settingsTestCommands?: unknown;
}): TestInterfaceCheck {
  const declared =
    sources.manifestFileDeclared ||
    isManifestDeclared({ settings: sources.settingsTestCommands });

  if (!declared) {
    return {
      status: "scaffold",
      files: [".lore/test-commands.yml", WORKFLOW_FILE],
    };
  }

  if (!sources.workflowFileDeclared) {
    return { status: "scaffold", files: [WORKFLOW_FILE] };
  }

  return { status: "configured" };
}

/** Substitute the runner-native test id into a `run` command's {selector} placeholder. */
export function substituteSelector(run: string, selector: string): string {
  return run.replaceAll("{selector}", selector);
}

/** Normalize entry; non-empty `run` is irreducible; `list` and `coverage_format` optional. */
function normalizeEntry(raw: unknown): TestCommandManifest | null {
  const entry = (raw ?? {}) as Record<string, unknown>;

  if (typeof entry.run !== "string" || entry.run.trim() === "") {
    return null;
  }

  return {
    list: normalizeList(entry.list),
    run: entry.run,
    coverage_format: normalizeCoverageFormat(entry.coverage_format),
    cwd: stringOr(entry.cwd, "."),
    path_prefix_strip: stringOr(entry.path_prefix_strip, ""),
    ...affectedFields(entry),
  };
}

/** The fields only `lore-code-trace affected` reads, each kept only when well-formed. */
function affectedFields(
  entry: Record<string, unknown>,
): Pick<TestCommandManifest, "list_files" | "run_all_when" | "test_dirs"> {
  return {
    ...optionalField("list_files", stringOr(entry.list_files, undefined)),
    ...optionalField("run_all_when", normalizeStringList(entry.run_all_when)),
    ...optionalField("test_dirs", normalizeStringMap(entry.test_dirs)),
  };
}

function stringOr<Fallback>(
  value: unknown,
  fallback: Fallback,
): string | Fallback {
  return typeof value === "string" ? value : fallback;
}

function optionalField<Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [K in Key]?: Value } {
  return value === undefined
    ? {}
    : ({ [key]: value } as { [K in Key]?: Value });
}

/** Array of strings, or undefined for anything else. */
function normalizeStringList(list: unknown): string[] | undefined {
  return Array.isArray(list) && list.every((glob) => typeof glob === "string")
    ? list
    : undefined;
}

/** Object whose values are all strings, or undefined for anything else. */
function normalizeStringMap(map: unknown): Record<string, string> | undefined {
  const isObject =
    typeof map === "object" && map !== null && !Array.isArray(map);

  return isObject &&
    Object.values(map).every((value) => typeof value === "string")
    ? (map as Record<string, string>)
    : undefined;
}

/** Non-empty `list` string, or undefined for anything else. */
function normalizeList(list: unknown): string | undefined {
  return typeof list === "string" && list.trim() !== "" ? list : undefined;
}

const COVERAGE_FORMATS: readonly CoverageFormat[] = [
  "lcov",
  "cobertura",
  "json",
];

/** Recognized `coverage_format` value, or undefined for anything else. */
function normalizeCoverageFormat(format: unknown): CoverageFormat | undefined {
  return COVERAGE_FORMATS.includes(format as CoverageFormat)
    ? (format as CoverageFormat)
    : undefined;
}
