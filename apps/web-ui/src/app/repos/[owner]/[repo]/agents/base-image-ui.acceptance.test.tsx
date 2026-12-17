// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import AgentList from "./AgentList";
import type { AgentDefinition } from "@/lib/agents-mirror";
import SettingsView from "../settings/SettingsView";
import { INITIAL_SAVE_STATE } from "../settings/SaveResultBanner";

const listAgents = vi.fn();
const listOrgAgents = vi.fn();
const fetchAgentUsage = vi.fn();
const getRepo = vi.fn();
const getAgentActivity = vi.fn();
const fetchDefinitionActivity = vi.fn();

vi.mock("@/lib/agents-api", () => ({
  listAgents: (...args: unknown[]) => listAgents(...args),
  listOrgAgents: (...args: unknown[]) => listOrgAgents(...args),
  fetchAgentUsage: (...args: unknown[]) => fetchAgentUsage(...args),
  fetchDefinitionActivity: (...args: unknown[]) =>
    fetchDefinitionActivity(...args),
  fetchRepoPack: async () => null,
}));
vi.mock("@/lib/api/repos", () => ({
  getRepo: (...args: unknown[]) => getRepo(...args),
  putRepoSettings: vi.fn(),
}));
vi.mock("@/lib/api/tasks", () => ({
  getAgentActivity: (...args: unknown[]) => getAgentActivity(...args),
}));

import RepoAgents from "./page";

const orgAgent: AgentDefinition = {
  name: "general",
  model: "claude-sonnet-4-6",
  model_fallback: null,
  timeout_minutes: 30,
  prompt: "p",
  image: "ubuntu:latest",
  execution_mode: "claude-code",
  review_required: true,
  config: null,
  project_id: null,
};

beforeEach(() => {
  listAgents.mockReset();
  listOrgAgents.mockReset();
  fetchAgentUsage.mockReset();
  getRepo.mockReset();
  getAgentActivity.mockReset();
  fetchDefinitionActivity.mockReset();
});

describe("Base Image UI Controls (Acceptance)", () => {
  it("renders a curated base image selector in Settings with platform-published images and not a free-form input", () => {
    const { container } = render(
      <SettingsView
        fullName="re-cinq/lore"
        team="platform"
        settings={{ base_image: "ghcr.io/re-cinq/lore-agent-node:latest" }}
        allRepos={[]}
        allBases={[]}
        saveAction={vi.fn(async () => INITIAL_SAVE_STATE)}
        moveMirror={vi.fn(async () => ({ ok: false as const, said: "unused" }))}
        secrets={{
          read: async () => ({ ok: false as const, said: "unused" }),
          save: async () => ({ ok: false as const, said: "unused" }),
          remove: async () => ({ ok: false as const, said: "unused" }),
        }}
      />,
    );

    const select = container.querySelector('select[name="base_image"]');

    expect(select).not.toBeNull();
    const input = container.querySelector(
      'input[name="base_image"][type="text"]',
    );

    expect(input).toBeNull();
  });

  it("renders the base image selector and effective image resolution on the RepoAgents tab", async () => {
    listAgents.mockResolvedValue([orgAgent]);
    listOrgAgents.mockResolvedValue([orgAgent]);
    fetchAgentUsage.mockResolvedValue(null);
    getRepo.mockResolvedValue({
      status: "ok",
      data: {
        full_name: "re-cinq/lore",
        settings: { base_image: "ghcr.io/re-cinq/lore-agent-node:latest" },
      },
    });
    getAgentActivity.mockResolvedValue({ status: "ok", data: { agents: [] } });

    const page = (await RepoAgents({
      params: Promise.resolve({ owner: "re-cinq", repo: "lore" }),
    })) as ReactElement;
    const { container } = render(page);
    const select = container.querySelector(
      'select[name="base_image"]',
    ) as HTMLSelectElement;

    expect(select?.value).toBe("ghcr.io/re-cinq/lore-agent-node:latest");
    expect(container.textContent).toContain("repo-base");
  });

  it("displays the effective image labelled by its resolution layer in the AgentList", () => {
    const { getByText } = render(<AgentList agents={[orgAgent]} />);

    expect(getByText(/ubuntu:latest/)).toBeInTheDocument();
    expect(getByText(/org-default/)).toBeInTheDocument();
  });

  it("asks for re-cinq/lore's own activity and shows general's 2 visits in its Last 30 days cell on the RepoAgents tab", async () => {
    listAgents.mockResolvedValue([orgAgent]);
    listOrgAgents.mockResolvedValue([orgAgent]);
    fetchAgentUsage.mockResolvedValue(null);
    getRepo.mockResolvedValue({ status: "ok", data: { settings: null } });
    getAgentActivity.mockResolvedValue({ status: "ok", data: { agents: [] } });
    fetchDefinitionActivity.mockResolvedValue({
      general: {
        name: "general",
        visits: 2,
        cost_usd: 0.5,
        tokens_in: 1_000,
        tokens_out: 200,
      },
    });

    const page = (await RepoAgents({
      params: Promise.resolve({ owner: "re-cinq", repo: "lore" }),
    })) as ReactElement;
    const { getByTestId } = render(page);

    expect(fetchDefinitionActivity.mock.calls).toEqual([["re-cinq/lore"]]);
    expect(getByTestId("activity-general").textContent).toEqual(
      "2 visits · $0.50 · 1.2k tokens",
    );
  });
});
