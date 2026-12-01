import type { TemplateSection } from "./context-assembly-templates.js";
import type {
  SourceItem,
  SerializedSection,
} from "./context-assembly-format.js";
import { dedupeItems } from "./context-assembly-format.js";
import type {
  FetchStatus,
  FetchResult,
  TraceSection,
} from "./context-assembly-types.js";
import {
  dropSeen,
  fitItemsToBudget,
  seenKey,
} from "./context-assembly-items.js";

/** Allocating the token budget across sections by priority, and packing each section's deduped items into its share. */

// Per-template default token budgets; research keeps the old 16K ceiling since it's memory/episode-heavy.
const TEMPLATE_DEFAULT_BUDGETS: Record<string, number | undefined> = {
  default: 8000,
  implementation: 8000,
  review: 8000,
  research: 16000,
};

/** Never below 2000 tokens: a budget small enough to fit nothing still costs a request, and an agent that receives an empty block cannot tell it from a repo with no context at all. */
export function assemblyBudget(
  templateName: string,
  maxTokens?: number,
): number {
  return Math.max(resolveEffectiveMax(templateName, maxTokens), 2000);
}

/** Each store's share when two are assembled side by side: half of what one assembly would get. */
export function halfBudget(
  templateName = "default",
  maxTokens?: number,
): number {
  return Math.floor(resolveEffectiveMax(templateName, maxTokens) / 2);
}

function resolveEffectiveMax(
  templateName: string,
  maxTokens: number | undefined,
): number {
  return maxTokens ?? TEMPLATE_DEFAULT_BUDGETS[templateName] ?? 8000;
}

// How far below the best chunk of the whole assembly a chunk may sit and still be kept (cosine similarity). Measured on 113 questions over production data: the document a question was written from sits within this of the best in nine cases out of ten, and the best chunk of an unrelated section sits further away in most.
export const RELEVANCE_MARGIN = 0.08;

const NOT_CLOSE_ENOUGH = "nothing close enough to the question";

const STATUS_REASON: Record<FetchStatus, string> = {
  ok: "",
  empty: "no results",
  error: "source error",
  "no-match": "no rule matched the query",
  disabled: "source disabled",
  timeout: "source timed out",
};

interface SectionFit {
  allocatedBudget: number;
  finalTokens: number;
  truncated: boolean;
  included: boolean;
  omitReason?: string;
  keptItems: SourceItem[];
}

/** What is left to hand out and how this section's share of it is weighted. */
interface SectionBudget {
  remaining: number;
  minTokens: number;
  nonEmptyWeight: number;
}

export interface FetchedSection {
  section: TemplateSection;
  res: FetchResult;
  /** Why the section holds nothing, when that is not what its source reported. */
  omitReason?: string;
}

interface SectionFitOutcome {
  section: TemplateSection;
  res: FetchResult;
  fit: SectionFit;
  deduped: SourceItem[];
  rawTokens: number;
}

export interface AllocatedSections {
  serialized: SerializedSection[];
  traceSections: TraceSection[];
}

interface SectionWeights {
  minTokens: number;
  nonEmptyWeight: number;
}

/** A section that contributed nothing. Zeroed rather than absent so the trace can still show it was considered — "omitted, budget exhausted" is information the caller acts on; a missing entry is not. */
const EXCLUDED_SECTION = {
  allocatedBudget: 0,
  finalTokens: 0,
  truncated: false,
  included: false,
  keptItems: [] as SourceItem[],
};

/** Allocate the token budget by priority (lower number = larger share), highest first, deducting as we go. A document is emitted in its highest-priority section only — no repeats across sections. */
export function allocateSections(
  fetched: FetchedSection[],
  minTokens: number,
): AllocatedSections {
  const related = closeToTheBest(fetched);

  return packSections(orderedByPriority(related), {
    minTokens,
    nonEmptyWeight: computeNonEmptyWeight(related),
  });
}

/** Every section with the chunks that sit far below the best one, anywhere, taken out. A section fills its share with whatever it has, so without this an ADR section with nothing to say about the question still spends a quarter of the budget. An item with no similarity (a memory, a rule, a keyword-only hit) was not measured and is never cut. */
function closeToTheBest(fetched: FetchedSection[]): FetchedSection[] {
  const floor = bestSimilarity(fetched) - RELEVANCE_MARGIN;

  return fetched.map(({ section, res }) => {
    const sources = res.sources.filter(
      (source) => source.similarity === undefined || source.similarity >= floor,
    );
    const cutToNothing = sources.length === 0 && res.sources.length > 0;

    return {
      section,
      res: { ...res, sources },
      ...(cutToNothing ? { omitReason: NOT_CLOSE_ENOUGH } : {}),
    };
  });
}

function bestSimilarity(fetched: FetchedSection[]): number {
  return Math.max(
    0,
    ...fetched.flatMap(({ res }) =>
      res.sources.map((source) => source.similarity ?? 0),
    ),
  );
}

function orderedByPriority(fetched: FetchedSection[]): FetchedSection[] {
  return [...fetched].sort((a, b) => a.section.priority - b.section.priority);
}

function computeNonEmptyWeight(fetched: FetchedSection[]): number {
  return (
    fetched
      .filter(({ res }) => res.sources.length > 0)
      .reduce((sum, f) => sum + (6 - f.section.priority), 0) || 1
  );
}

/** Walk the priority-ordered sections, deducting each included section's tokens from what the rest may spend. */
function packSections(
  ordered: FetchedSection[],
  weights: SectionWeights,
): AllocatedSections {
  let remaining = weights.minTokens;
  const serialized: SerializedSection[] = [];
  const traceSections: TraceSection[] = [];
  const seen = new Set<string>();

  for (const entry of ordered) {
    const outcome = fitOneSection(entry, seen, remaining, weights);

    const { fit } = outcome;

    if (fit.included) {
      remaining -= fit.finalTokens;
      serialized.push(buildSerializedSection(entry.section, fit));
      fit.keptItems.forEach((it) => seen.add(seenKey(it)));
    }
    traceSections.push(buildTraceSection(outcome));
  }

  return { serialized, traceSections };
}

/** One section's dedupe-then-fit pass, against what the sections before it already claimed. Reads `seenAcrossSections` without adding to it — a section that ends up omitted must not hold its documents back from the sections after it. */
function fitOneSection(
  { section, res, omitReason }: FetchedSection,
  seenAcrossSections: Set<string>,
  remaining: number,
  { minTokens, nonEmptyWeight }: SectionWeights,
): SectionFitOutcome {
  const deduped = dropSeen(
    dedupeItems(res.sources),
    new Set(seenAcrossSections),
  );
  const rawTokens = deduped.reduce((sum, i) => sum + i.tokens, 0);
  const fitted = fitSection(deduped, res.status, section, {
    remaining,
    minTokens,
    nonEmptyWeight,
  });
  const fit = omitReason ? { ...fitted, omitReason } : fitted;

  return { section, res, fit, deduped, rawTokens };
}

/** Budget one section's deduped items: how much it gets, what survives, why it was omitted. Pure — the caller applies the deduction. */
function fitSection(
  deduped: SourceItem[],
  status: FetchStatus,
  section: { priority: number; max_tokens?: number },
  budget: SectionBudget,
): SectionFit {
  if (deduped.length === 0) {
    return { ...EXCLUDED_SECTION, omitReason: emptyStatusReason(status) };
  }

  if (budget.remaining <= 0) {
    return budgetExhausted();
  }
  const allocatedBudget = allocate(section, budget);

  // Under ~100 tokens there is no room for a useful excerpt — half a paragraph is worse than saying the section was omitted.
  if (allocatedBudget <= 100) {
    return budgetExhausted(allocatedBudget);
  }

  return fittedSection(deduped, allocatedBudget);
}

function emptyStatusReason(status: FetchStatus): string {
  return STATUS_REASON[status] || "empty";
}

/** No room left — either the running total ran out, or this section's share was too small to hold a useful excerpt. */
function budgetExhausted(allocatedBudget = 0): SectionFit {
  return {
    ...EXCLUDED_SECTION,
    allocatedBudget,
    omitReason: "budget exhausted",
  };
}

/** How many tokens this section may spend. Weighted by PRIORITY — priority 1 gets the largest share — and normalized across the sections that actually returned something, so an empty source hands its budget to the others rather than wasting it. The 1.5x allows deliberate per-section overflow: sections rarely fill their share exactly, and the hard `remaining` cap still bounds the total. */
function allocate(
  section: { priority: number; max_tokens?: number },
  { remaining, minTokens, nonEmptyWeight }: SectionBudget,
): number {
  const weight = (6 - section.priority) / nonEmptyWeight;

  return Math.min(
    section.max_tokens ?? Infinity,
    Math.floor(minTokens * weight * 1.5),
    remaining,
  );
}

/** The items that fit, packed at the section's allocated share with the per-doc cap applied. */
function fittedSection(
  deduped: SourceItem[],
  allocatedBudget: number,
): SectionFit {
  return includedSection(
    allocatedBudget,
    fitItemsToBudget(
      deduped,
      allocatedBudget,
      perDocCapFor(deduped, allocatedBudget),
    ),
  );
}

/** Caps any single competing document to half the budget so a mega-doc can't crowd out smaller ones; a lone document keeps it all. */
function perDocCapFor(
  deduped: SourceItem[],
  allocatedBudget: number,
): number | undefined {
  return deduped.length > 1 ? Math.floor(allocatedBudget * 0.5) : undefined;
}

/** A section that did contribute. `included` is keyed on items kept, not on budget spent: a section allocated room that nothing fitted into is omitted, not empty. */
function includedSection(
  allocatedBudget: number,
  fit: ReturnType<typeof fitItemsToBudget>,
): SectionFit {
  return {
    allocatedBudget,
    finalTokens: fit.kept.reduce((sum, i) => sum + i.tokens, 0),
    truncated: fit.truncated,
    included: fit.kept.length > 0,
    keptItems: fit.kept,
  };
}

function buildSerializedSection(
  section: TemplateSection,
  fit: SectionFit,
): SerializedSection {
  return {
    header: section.header,
    source: section.source,
    priority: section.priority,
    documents: fit.keptItems,
    truncated: fit.truncated,
  };
}

function buildTraceSection(outcome: SectionFitOutcome): TraceSection {
  const { section, res, fit, deduped, rawTokens } = outcome;

  return {
    header: section.header,
    source: section.source,
    priority: section.priority,
    status: res.status,
    allocatedBudget: Number.isFinite(fit.allocatedBudget)
      ? fit.allocatedBudget
      : (section.max_tokens ?? 0),
    rawTokens,
    finalTokens: fit.finalTokens,
    truncated: fit.truncated,
    included: fit.included,
    omitReason: fit.omitReason,
    ...vectorLegTrace(res),
    items: fit.included ? fit.keptItems : deduped,
  };
}

function vectorLegTrace(res: FetchResult): Pick<TraceSection, "vectorLegRows"> {
  return res.vectorLegRows === undefined
    ? {}
    : { vectorLegRows: res.vectorLegRows };
}
