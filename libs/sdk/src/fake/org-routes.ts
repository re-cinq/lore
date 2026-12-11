// The fake Lore's organization routes: the repositories it holds, memory and episodes.

import { enforceTrue } from "../lore-error.js";
import type { OperationOf, RequestOf } from "../operations.js";
import { gitOf } from "./git-seed.js";
import { refuse } from "./refusal.js";
import { limitOf, route, scoreOf } from "./route.js";
import type { FakeState, RepoState } from "./state.js";

type MemoryBody = RequestOf<OperationOf<"/api/memory", "post">>["body"];
type Write = Extract<MemoryBody, { action: "write" }>;
type Search = Extract<MemoryBody, { action: "search" }>;

const DEFAULT_HITS = 10;
const MAX_PROJECTS = 100;

function written(state: FakeState, { key, value, agent_id = "fake" }: Write) {
  const known = state.memories.find((memory) => memory.key === key);
  const version = (known?.version ?? 0) + 1;

  state.memories = [
    ...state.memories.filter((memory) => memory !== known),
    { key, value, agent_id, version },
  ];

  return { key, version, agent_id, created_at: state.now() };
}

function hits(
  { memories }: FakeState,
  { query, limit = DEFAULT_HITS }: Search,
) {
  return memories
    .map(({ key, value, agent_id }) => ({
      key,
      value,
      score: scoreOf(query, `${key} ${value}`),
      agent_id,
      source: "memory" as const,
    }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

const memoryRoutes = [
  route("post", "/api/memory", ({ state, body }) => {
    if (body.action === "write") {
      return written(state, body);
    }
    enforceTrue(
      body.action === "search",
      refuse(501),
      `the fake Lore does not serve the memory action ${body.action}`,
    );

    return hits(state, body);
  }),
  route("post", "/api/episode", ({ state }) => ({
    status: "ok",
    episode_id: state.nextId("episode"),
  })),
];

function named({ name: fullName, team, onboardedAt }: RepoState) {
  const [owner, name] = fullName.split("/");

  return {
    full_name: fullName,
    owner,
    name,
    team,
    onboarded_at: onboardedAt,
    last_ingested_at: null,
    onboarding_pr_merged: true,
  };
}

const projectRoutes = [
  route("get", "/api/repos/onboarded", ({ state, query }) => {
    const limit = Math.min(limitOf(query, MAX_PROJECTS), MAX_PROJECTS);
    const offset = Number(query.get("offset") ?? 0);

    enforceTrue(
      Number.isInteger(offset) && offset >= 0,
      refuse(400),
      "offset must be a whole number, 0 or more",
    );
    const held = [...state.repos.values()];

    return {
      repos: held.slice(offset, offset + limit).map(named),
      total: held.length,
      limit,
      offset,
    };
  }),
];

/** The organization's repositories by full name: the seed's list, then every seeded repository, which is onboarded. */
function organisationOf(
  state: FakeState,
  { withArchived }: { withArchived: boolean },
) {
  return listings(state)
    .filter(([, { archived }]) => withArchived || !archived)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([fullName, { visibility, onboarded }]) => {
      const [owner, name] = fullName.split("/");

      return { fullName, owner, name, visibility, onboarded };
    });
}

function listings({ organisation, repos }: FakeState) {
  const listed = new Map(
    organisation.map(({ fullName, visibility, archived }) => [
      fullName,
      {
        visibility: visibility ?? null,
        onboarded: false,
        archived: archived ?? false,
      },
    ]),
  );

  repos.forEach((repo, fullName) =>
    listed.set(fullName, {
      visibility: gitOf(repo).visibility,
      onboarded: true,
      archived: repo.archived ?? false,
    }),
  );

  return [...listed];
}

const organisationRoutes = [
  route("get", "/api/github/repositories", ({ state, query }) => ({
    repositories: organisationOf(state, {
      withArchived: query.get("archived") !== "false",
    }),
  })),
];

export const orgRoutes = [
  ...projectRoutes,
  ...organisationRoutes,
  ...memoryRoutes,
];
