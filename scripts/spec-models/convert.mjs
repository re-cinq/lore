#!/usr/bin/env node
// Converts specs/<name>/spec.md into Maude models with a fresh converter per sitting, and keeps a model only when spec-proof accepts it.
// usage: convert.mjs plan | convert.mjs run <model> <spec>... | convert.mjs run <model> --all
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PACKAGE = process.env.SPEC_PROOF_PACKAGE ?? "/home/bogdan/.local/share/spec-proof-released/node_modules/@re-cinq/spec-proof";
const EXAMPLE = process.env.SPEC_PROOF_EXAMPLE ?? "/home/bogdan/workspace/spec-proof/examples/library";
const CLI = join(PACKAGE, "dist", "cli.js");
const RESULTS = join(HERE, "results.jsonl");
const REJECTED = join(REPO, ".spec-proof", "rejected");
const ITEMS_PER_SITTING = 45;
const MINUTES_PER_SITTING = 25;
const GONE = /^(retired|rejected)/i;
const HEADING = /^(#{1,6})\s+(.*\S)\s*$/;
const LIST_ITEM = /^\s*(?:[-*]|\d+\.)\s/;
const TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash(spec-proof *)", "Bash(ls *)", "Bash(cat *)"];
const NO_TOOLS = ["Agent", "Workflow", "ScheduleWakeup", "Artifact", "Skill"];

const specFile = (name) => join(REPO, "specs", name, "spec.md");
const specLines = (name) => readFileSync(specFile(name), "utf8").split("\n");
const allSpecs = () => readdirSync(join(REPO, "specs")).filter((name) => existsSync(specFile(name)));
const modelsOf = (folder) => (existsSync(folder) ? readdirSync(folder).filter((file) => file.endsWith(".maude")) : []);
const LOCKS = join(REPO, ".spec-proof", "locks");
const records = () => (existsSync(RESULTS) ? readFileSync(RESULTS, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const recordsOf = (name) => records().filter(({ spec }) => spec === name);
/** how many sittings of a spec are kept, counted from the first */
const sittingsKept = (name) => recordsOf(name).reduce((kept, { accepted, sitting }) => (accepted && sitting === kept + 1 ? sitting : kept), 0);
const isModelled = (name) => recordsOf(name).some(({ accepted, sitting, sittings }) => accepted && sitting === sittings);
const isGivenUp = (name) => !isModelled(name) && recordsOf(name).at(-1)?.accepted === false && recordsOf(name).at(-1)?.attempt === 2;
const isTaken = (name) => existsSync(join(LOCKS, name));

function take(name) {
  try {
    mkdirSync(join(LOCKS, name));

    return true;
  } catch {
    return false;
  }
}

function statusOf(name) {
  const row = specLines(name).find((line) => /^\|\s*\**Status\**\s*\|/i.test(line)) ?? "";

  return (row.split("|")[2] ?? "").replaceAll("*", "").trim();
}

const liveSpecs = () => allSpecs().filter((name) => !GONE.test(statusOf(name)));

function namedBy(name, names) {
  const text = readFileSync(specFile(name), "utf8");

  return names.filter((other) => other !== name && new RegExp(`specs/${other}(?![\\w-])`).test(text));
}

/** The specs in the order they are converted: one whose named specs are all done goes first; a knot is cut at the most named spec. */
export function conversionOrder(names) {
  const names_ = [...names];
  const named = new Map(names_.map((name) => [name, namedBy(name, names_)]));
  const timesNamed = (name) => names_.filter((other) => named.get(other).includes(name)).length;
  const order = [];

  while (order.length < names_.length) {
    const left = names_.filter((name) => !order.includes(name));
    const ready = left.filter((name) => named.get(name).every((other) => order.includes(other)));
    const pool = ready.length > 0 ? ready : left;

    order.push([...pool].sort((one, other) => timesNamed(other) - timesNamed(one) || one.localeCompare(other))[0]);
  }

  return order.map((name) => ({ name, named: named.get(name) }));
}

/** The sittings of one spec: consecutive headings with list items under them, about ITEMS_PER_SITTING items a sitting. */
export function sittingsOf(lines) {
  const spans = [];

  for (const line of lines) {
    const heading = HEADING.exec(line)?.[2];

    if (heading) {spans.push({ heading, items: 0 });}
    else if (LIST_ITEM.test(line) && spans.length > 0) {spans.at(-1).items += 1;}
  }
  const sittings = [];

  for (const span of spans.filter(({ items }) => items > 0)) {
    const last = sittings.at(-1);

    if (last && last.items + span.items <= ITEMS_PER_SITTING) {
      last.headings.push(span.heading);
      last.items += span.items;
    } else {
      sittings.push({ headings: [span.heading], items: span.items });
    }
  }

  return sittings;
}

const WHOLE = (task) =>
  `Read skills/convert-spec/SKILL.md and follow it to convert specs/${task}/spec.md into specs/${task}/spec.maude and specs/${task}/check.maude. The command spec-proof is on the path. Work only inside this folder.`;

const PART = (task, sitting, index, count) =>
  `Read skills/convert-spec/SKILL.md and follow it to convert specs/${task}/spec.md. The spec is too long for one sitting, so it is converted in ${count} sittings and this is sitting ${index + 1}. ` +
  `Convert only the sections under these headings, as parts split the way the skill says: ${sitting.headings.map((heading) => `"${heading}"`).join(", ")}. ` +
  (index > 0 ? `The parts of earlier sittings are in specs/${task}/: read them, reuse their facts, and leave what they state as it is. ` : "") +
  `Then bring specs/${task}/spec.maude and specs/${task}/check.maude up to date so they hold every part written so far, and make lint, links and check pass for them. ` +
  (index < count - 1 ? `links will count statements in sections no part claims: those belong to later sittings and are expected. ` : `This is the last sitting: links must count no statement in an unclaimed section. `) +
  `The command spec-proof is on the path. Work only inside this folder.`;

function closure(names, named) {
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) {return;}
    seen.add(name);
    (named.get(name) ?? []).forEach(walk);
  };

  names.forEach(walk);

  return [...seen];
}

function layOut(task, builtOn) {
  const folder = mkdtempSync(join(tmpdir(), `spec-models-${task}-`));

  for (const part of ["kernel", "skills"]) {cpSync(join(PACKAGE, part), join(folder, part), { recursive: true });}
  // 0.1.1 ships the skill without the worked example it tells the converter to read
  cpSync(EXAMPLE, join(folder, "examples", "library"), { recursive: true });

  for (const spec of [task, ...builtOn]) {
    const target = join(folder, "specs", spec);

    mkdirSync(target, { recursive: true });
    cpSync(specFile(spec), join(target, "spec.md"));

    for (const model of modelsOf(join(REPO, "specs", spec))) {cpSync(join(REPO, "specs", spec, model), join(target, model));}
  }
  mkdirSync(join(folder, ".tools"), { recursive: true });
  writeFileSync(join(folder, ".tools", "spec-proof"), `#!/bin/sh\nexec node "${CLI}" "$@"\n`);
  chmodSync(join(folder, ".tools", "spec-proof"), 0o755);

  return folder;
}

const tool = (folder, parameters) =>
  spawnSync("node", [CLI, ...parameters], { cwd: folder, encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, SPEC_PROOF_MAUDE_TIMEOUT_MS: "120000" } });

function parsedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** What spec-proof says of the task's model as it stands in the folder. */
function judged(folder, task, last) {
  const taskFolder = join("specs", task);
  const models = modelsOf(join(folder, taskFolder));
  const refusal = (why) => ({ accepted: false, why });

  if (!models.includes("check.maude") || !models.includes("spec.maude")) {return refusal("no spec.maude or check.maude");}
  const parts = models.filter((file) => file !== "check.maude");
  const linked = parts.length > 1 ? parts.filter((file) => file !== "spec.maude") : parts;
  const lint = tool(folder, ["lint", "--load", join(taskFolder, "check.maude"), ...parts.map((file) => join(taskFolder, file))]);

  if (lint.status !== 0) {return refusal(`lint: ${lint.stdout.trim().split("\n").slice(-6).join(" | ")}${lint.stderr.slice(0, 300)}`);}
  const links = tool(folder, ["links", "--json", ...linked.map((file) => join(taskFolder, file))]);
  const linkReport = parsedJson(links.stdout);

  if (links.status !== 0 || !linkReport) {return refusal(`links: ${(linkReport?.problems ?? []).slice(0, 4).map(({ rule, message }) => `${rule} ${message}`).join(" | ")}`);}
  const unclaimed = (linkReport.unclaimed ?? []).filter(({ file }) => file.includes(`${task}/spec.md`)).reduce((sum, { statements }) => sum + statements, 0);

  if (last && unclaimed > 0) {return refusal(`${unclaimed} statements in sections no part claims`);}
  // a module cannot be named after a folder that starts with a digit, so the check module is read, not derived
  const module = /^\s*mod\s+(\S+-CHECK)\s+is/m.exec(readFileSync(join(folder, taskFolder, "check.maude"), "utf8"))?.[1];

  if (!module) {return refusal("check.maude holds no module named <NAME>-CHECK");}
  const check = tool(folder, ["check", "--json", join(taskFolder, "check.maude"), module]);
  const report = parsedJson(check.stdout);

  if (!report) {return refusal(`check did not run: ${(check.stderr || check.stdout).slice(0, 400)}`);}

  return {
    accepted: true,
    linked: linkReport.links.length,
    skipped: linkReport.skipped?.length ?? 0,
    unclaimed,
    toSettle: report.toSettle,
    modelLines: parts.reduce((sum, file) => sum + readFileSync(join(folder, taskFolder, file), "utf8").split("\n").length, 0),
    files: parts.length + 1,
  };
}

function sit(folder, model, instruction) {
  const started = Date.now();
  const agent = spawnSync(
    "claude",
    ["-p", instruction, "--model", model, "--output-format", "json", "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--allowedTools", ...TOOLS, "--disallowedTools", ...NO_TOOLS],
    { cwd: folder, encoding: "utf8", timeout: MINUTES_PER_SITTING * 60_000, maxBuffer: 1 << 28, env: { ...process.env, PATH: `${join(folder, ".tools")}:${process.env.PATH ?? ""}`, PWD: folder } },
  );
  const answer = parsedJson(agent.stdout ?? "") ?? {};

  return {
    minutes: Math.round((Date.now() - started) / 6000) / 10,
    costUsd: answer.total_cost_usd ?? null,
    turns: answer.num_turns ?? null,
    ended: agent.signal === "SIGTERM" ? "out of time" : (answer.subtype ?? `exit ${agent.status}`),
    closing: typeof answer.result === "string" ? answer.result.slice(-3000) : "",
  };
}

function keep(folder, task) {
  for (const model of modelsOf(join(folder, "specs", task))) {cpSync(join(folder, "specs", task, model), join(REPO, "specs", task, model));}
}

function convert(task, model, named) {
  const lines = specLines(task);
  const sittings = sittingsOf(lines);
  const plan = sittings.length <= 1 ? [null] : sittings;
  const builtOn = closure(named.get(task) ?? [], named).filter((name) => name !== task && isModelled(name));
  const waitsFor = (named.get(task) ?? []).filter((name) => !isModelled(name));

  for (const [index, sitting] of plan.entries()) {
    if (index < sittingsKept(task)) {continue;}
    const last = index === plan.length - 1;
    let outcome;

    for (const attempt of [1, 2]) {
      const folder = layOut(task, builtOn);
      const instruction = sitting ? PART(task, sitting, index, plan.length) : WHOLE(task);
      const run = sit(folder, model, instruction);
      const verdict = judged(folder, task, last);

      outcome = { spec: task, specLines: lines.length, sitting: index + 1, sittings: plan.length, attempt, model, builtOn, waitsFor, ...run, ...verdict, folder };
      appendFileSync(RESULTS, `${JSON.stringify(outcome)}\n`);
      console.log(`[lore] ${task} ${index + 1}/${plan.length} #${attempt}: ${verdict.accepted ? `kept, ${verdict.linked} linked, ${verdict.toSettle} to settle` : `refused, ${verdict.why}`} ($${run.costUsd?.toFixed(2)}, ${run.minutes} min)`);

      if (verdict.accepted) {
        keep(folder, task);
        break;
      }
      mkdirSync(REJECTED, { recursive: true });
      cpSync(join(folder, "specs", task), join(REJECTED, `${task}-${index + 1}-${attempt}`), { recursive: true });
    }

    if (!outcome.accepted) {return false;}
  }

  return true;
}

const [command, model, ...wanted] = process.argv.slice(2);
const order = conversionOrder(liveSpecs());
const named = new Map(order.map(({ name, named: others }) => [name, others]));

if (command === "plan") {
  for (const { name, named: others } of order) {
    const sittings = sittingsOf(specLines(name));

    console.log(`${name}\t${specLines(name).length} lines\t${sittings.reduce((sum, { items }) => sum + items, 0)} items\t${Math.max(1, sittings.length)} sittings\t${isModelled(name) ? "modelled" : "-"}\t${others.join(",")}`);
  }
} else if (command === "run" && model) {
  const names = order.map(({ name }) => name);

  if (wanted.includes("--all")) {
    // several of these may run at once: a spec is taken by one, and waits while a spec it names is being converted by another
    mkdirSync(LOCKS, { recursive: true });

    for (;;) {
      const open = names.filter((name) => !isModelled(name) && !isGivenUp(name));
      const free = open.filter((name) => !isTaken(name) && !named.get(name).some(isTaken));
      const task = free.find(take);

      if (open.length === 0 || (!task && !open.some(isTaken))) {break;}

      if (!task) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
        continue;
      }

      try {
        convert(task, model, named);
      } finally {
        rmSync(join(LOCKS, task), { recursive: true, force: true });
      }
    }
  } else {
    for (const task of names.filter((name) => wanted.includes(name))) {convert(task, model, named);}
  }
} else {
  console.error("usage: convert.mjs plan | convert.mjs run <model> <spec>... | convert.mjs run <model> --all");
  process.exitCode = 1;
}
