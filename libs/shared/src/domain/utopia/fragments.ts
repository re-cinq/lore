// The parts a statement item is built from, and the halving that keeps every item under Utopia's push limits.

import { createHash } from "node:crypto";
import {
  MAX_ITEM_BYTES,
  MAX_STATEMENTS_PER_ITEM,
  fitsOneItem,
  itemBytes,
  type Entity,
  type Statement,
  type StatementItem,
} from "./statements.js";

export interface Fragment {
  e: Entity[];
  s: Statement[];
}

export type Unnamed = Omit<StatementItem, "externalId">;

export const MAX_TEXT_CHARS = 4000;

/** Words Utopia searches and cites: every run of whitespace collapsed to one space, cut past MAX_TEXT_CHARS so one text never pushes its item past the limits. */
export function cutText(text: string): string {
  const words = text.replace(/\s+/g, " ").trim();

  return words.length > MAX_TEXT_CHARS
    ? `${words.slice(0, MAX_TEXT_CHARS)}…`
    : words;
}

/** Entities once each by Utopia's name key and statements once each, in first-seen order, so a test two links name twice, or two tests one title names, appears once. */
export function joinFragments(head: Fragment, parts: Fragment[]): Unnamed {
  const fragments = [head, ...parts];

  return {
    e: firstOfEach(
      fragments.flatMap((fragment) => fragment.e),
      ([name]) => nameKey(name),
    ),
    s: firstOfEach(
      fragments.flatMap((fragment) => fragment.s),
      (statement) => JSON.stringify(statement),
    ),
  };
}

/** Utopia's `name_key`: it answers 422 for a whole item listing two entities with one key, and folds a statement's subject onto the listed entity the same way. */
function nameKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

function firstOfEach<T>(values: T[], keyOf: (value: T) => string): T[] {
  const byKey = new Map<string, T>();

  for (const value of values) {
    byKey.set(keyOf(value), byKey.get(keyOf(value)) ?? value);
  }

  return [...byKey.values()];
}

/** Packs the parts in order into as few items as stay under the push limits: the first item keeps the plain id and the rest take `.2`, `.3`, so an unsplit item's id never changes. A part too big for any item travels alone. */
export function splitToFit<T>(
  externalId: string,
  parts: T[],
  build: (parts: T[]) => Unnamed,
): StatementItem[] {
  return fittingGroups(parts, build).map((group, index) => ({
    externalId: index === 0 ? externalId : `${externalId}.${index + 1}`,
    ...build(group),
  }));
}

/** One pass over the parts, each measured once: a part joins the open group while the running total stays under the limits, otherwise it opens the next group. The total counts every part in full, an upper bound since joining drops repeats, and a group that still does not fit once built is halved. */
function fittingGroups<T>(parts: T[], build: (parts: T[]) => Unnamed): T[][] {
  const head = sizeOf(build([]));
  const groups: T[][] = [];
  let open: Sized<T> = { parts: [], size: head };

  for (const part of parts) {
    const added = minus(sizeOf(build([part])), head);
    const grown = plus(open.size, added);

    if (open.parts.length === 0 || within(grown)) {
      open = { parts: [...open.parts, part], size: grown };
      continue;
    }
    groups.push(open.parts);
    open = { parts: [part], size: plus(head, added) };
  }

  return [...groups, open.parts].flatMap((group) => confirmed(group, build));
}

interface Size {
  statements: number;
  bytes: number;
}

interface Sized<T> {
  parts: T[];
  size: Size;
}

function sizeOf(built: Unnamed): Size {
  return {
    statements: built.s.length,
    bytes: itemBytes({ externalId: "", ...built }),
  };
}

function plus(a: Size, b: Size): Size {
  return { statements: a.statements + b.statements, bytes: a.bytes + b.bytes };
}

function minus(a: Size, b: Size): Size {
  return { statements: a.statements - b.statements, bytes: a.bytes - b.bytes };
}

function within(size: Size): boolean {
  return (
    size.statements <= MAX_STATEMENTS_PER_ITEM && size.bytes <= MAX_ITEM_BYTES
  );
}

/** The group as built, halved until each half fits; a single part too big for any item travels alone. */
function confirmed<T>(group: T[], build: (parts: T[]) => Unnamed): T[][] {
  if (group.length <= 1 || fitsOneItem({ externalId: "", ...build(group) })) {
    return [group];
  }
  const half = Math.ceil(group.length / 2);

  return [
    ...confirmed(group.slice(0, half), build),
    ...confirmed(group.slice(half), build),
  ];
}

/** A part with the keys that place it: the first decides which item it shares with its neighbours, the second where it goes once that key alone overflows an item. */
export interface KeyedPart<T> {
  keys: readonly [string, string];
  part: T;
}

interface Placed<T> {
  part: T;
  bits: Buffer;
}

interface Leaf<T> {
  depth: number;
  path: bigint;
  parts: T[];
}

/** Packs the parts into items by their keys rather than by their place in the list, so a part added or dropped changes the one item holding its key and no other: parts that fit one item keep the plain id; otherwise they divide on the bits of their keys' hash, halving again only where a half still overflows. A half of zero bits keeps the id of the group it was cut from and the other takes `.N`, a number that names its bits, so an item that overflows keeps its id and gains one beside it. */
export function splitByKey<T>(
  externalId: string,
  parts: KeyedPart<T>[],
  build: (parts: T[]) => Unnamed,
): StatementItem[] {
  const root = { depth: 0, path: 0n, parts: placedOf(parts) };

  return leavesOf(root, build).map((leaf) => ({
    externalId: leafId(externalId, leaf.depth, leaf.path),
    ...build(leaf.parts),
  }));
}

/** Each part with the bits that place it; a part repeating the keys of an earlier one counts as the second, third, … of them, so even equal keys can be told apart once they overflow an item. */
function placedOf<T>(parts: KeyedPart<T>[]): Placed<T>[] {
  const seen = new Map<string, number>();

  return parts.map(({ keys: [file, name], part }) => {
    const repeat = seen.get(`${file}\n${name}`) ?? 0;

    seen.set(`${file}\n${name}`, repeat + 1);

    return {
      part,
      bits: bitsOf([file, repeat === 0 ? name : `${name}\n${repeat}`]),
    };
  });
}

const FILE_BYTES = 4;
const KEY_BITS = 8 * (FILE_BYTES + 32);

/** The first 32 bits of the first key's SHA-256, which keep a file's parts together, then the whole SHA-256 of the second, so no two parts share every bit. */
function bitsOf([file, name]: readonly [string, string]): Buffer {
  return Buffer.concat([
    createHash("sha256").update(file).digest().subarray(0, FILE_BYTES),
    createHash("sha256").update(name).digest(),
  ]);
}

/** The group itself when it fits, holds one part or has no bit left to divide on; otherwise the leaves of its two halves, zeros first. */
function leavesOf<T>(
  group: Leaf<Placed<T>>,
  build: (parts: T[]) => Unnamed,
): Leaf<T>[] {
  const parts = group.parts.map((placed) => placed.part);

  if (
    group.parts.length <= 1 ||
    group.depth === KEY_BITS ||
    fitsOneItem({ externalId: "", ...build(parts) })
  ) {
    return [{ ...group, parts }];
  }

  return dividedOf(group).flatMap((half) => leavesOf(half, build));
}

/** The two halves at the first bit the parts differ in: the bits they all share are walked without building the group again. */
function dividedOf<T>(group: Leaf<Placed<T>>): Leaf<Placed<T>>[] {
  const halves = halvesOf(group);
  const [only] = halves;

  return halves.length === 1 && only.depth < KEY_BITS
    ? dividedOf(only)
    : halves;
}

/** The parts whose next bit is 0, then those whose next bit is 1, one level down; a half with no part is left out. */
function halvesOf<T>(group: Leaf<Placed<T>>): Leaf<Placed<T>>[] {
  return [0, 1]
    .map((bit) => ({
      depth: group.depth + 1,
      path: (group.path << 1n) | BigInt(bit),
      parts: group.parts.filter(
        (placed) => bitAt(placed.bits, group.depth) === bit,
      ),
    }))
    .filter((half) => half.parts.length > 0);
}

function bitAt(bits: Buffer, index: number): number {
  return (bits[index >> 3] >> (7 - (index & 7))) & 1;
}

/** The id of the leaf whose bits end in 1 once its trailing zeros are dropped: the plain id when none is left, else `.N` with N the bits behind a leading 1 (`.3` for `1`, `.5` for `01`, `.7` for `11`). */
function leafId(externalId: string, depth: number, path: bigint): string {
  if (depth === 0) {
    return externalId;
  }

  return (path & 1n) === 0n
    ? leafId(externalId, depth - 1, path >> 1n)
    : `${externalId}.${(1n << BigInt(depth)) | path}`;
}
