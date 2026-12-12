// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import AgentList from "./AgentList";
import type { AgentDefinition } from "@/lib/agents-mirror";
import type { AgentUsage, AgentUsageRef } from "@/lib/agents-api";

const usageOf = (refs: Record<string, AgentUsageRef[]>): AgentUsage => ({
  refs,
});
const org: AgentDefinition = {
  name: "general",
  model: "claude-sonnet-4-6",
  model_fallback: null,
  timeout_minutes: 30,
  prompt: "p",
  image: null,
  execution_mode: "claude-code",
  review_required: true,
  config: null,
  project_id: null,
};
const project: AgentDefinition = { ...org, name: "review", project_id: "p1" };

describe("AgentList", () => {
  it("renders one table row per definition under the Name/Scope/Model/Timeout/Mode/Used by/Last 30 days columns", () => {
    const { container } = render(<AgentList agents={[org, project]} />);
    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (th) => th.textContent,
    );

    expect(headers).toEqual([
      "Name",
      "Scope",
      "Model",
      "Timeout",
      "Mode",
      "Used by",
      "Last 30 days",
    ]);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it('labels an inherited agent "org" and an overridden one "project"', () => {
    const { container } = render(<AgentList agents={[org, project]} />);
    const pills = Array.from(container.querySelectorAll(".status-pill")).map(
      (p) => p.textContent,
    );

    expect(pills).toEqual(["org", "project"]);
  });

  it("offers no link or button on the rows of the org default general and the project definition review", () => {
    const { container } = render(<AgentList agents={[org, project]} />);

    expect({
      links: container.querySelectorAll("tbody a").length,
      buttons: container.querySelectorAll("button").length,
    }).toEqual({ links: 0, buttons: 0 });
  });

  it("tells the reader a project definition is a file in the repository's .lore/agents/ folder", () => {
    const { getByText } = render(<AgentList agents={[project]} />);

    expect(
      getByText(/folder\. Change one by merging that file/),
    ).toBeInTheDocument();
  });

  it("shows an empty state when there are no agent definitions", () => {
    const { getByText } = render(<AgentList agents={[]} />);

    expect(getByText(/No agent definitions resolved/)).toBeInTheDocument();
  });

  it("shows the blueprint nodes that use a definition, naming each line once with its nodes grouped and duplicates collapsed", () => {
    const { getByTestId } = render(
      <AgentList
        agents={[org]}
        usage={usageOf({
          general: [
            { blueprint: "general", node_id: "implement", inherited: true },
            { blueprint: "general", node_id: "review", inherited: true },
            { blueprint: "general", node_id: "review", inherited: true },
            { blueprint: "gap-fill", node_id: "refine", inherited: false },
          ],
        })}
      />,
    );

    expect(getByTestId("usage-general").textContent).toEqual(
      "used by general · implement, review; gap-fill · refine (station_ref)",
    );
  });

  it("an unreferenced claude-code definition reads as a single-agent task type, not dormant", () => {
    const { getByTestId } = render(
      <AgentList agents={[org]} usage={usageOf({})} />,
    );

    expect(getByTestId("usage-general").textContent).toEqual(
      "no assembly line — runs as a single agent",
    );
  });

  it("an unreferenced station-mode definition is flagged as not referenced by any assembly line", () => {
    const station: AgentDefinition = {
      ...org,
      name: "def-github_action",
      execution_mode: "station",
    };
    const { getByTestId } = render(
      <AgentList agents={[station]} usage={usageOf({})} />,
    );

    expect(getByTestId("usage-def-github_action").textContent).toEqual(
      "not referenced by any assembly line",
    );
  });

  it("null usage (endpoint unreachable) renders a dash, never an unreferenced claim", () => {
    const { getByTestId } = render(<AgentList agents={[org]} usage={null} />);

    expect(getByTestId("usage-general").textContent).toEqual("—");
  });

  it("the Mode cell shows the deduped line names for a referenced claude-code recipe, single agent for a blueprint-less one, and the raw mode when usage is unknown", () => {
    const referenced = render(
      <AgentList
        agents={[org]}
        usage={usageOf({
          general: [
            { blueprint: "general", node_id: "implement", inherited: true },
            { blueprint: "general", node_id: "review", inherited: true },
            { blueprint: "gap-fill", node_id: "refine", inherited: false },
          ],
        })}
      />,
    );

    expect(referenced.getByTestId("mode-general").textContent).toEqual(
      "general, gap-fill",
    );
    referenced.unmount();

    const blueprintless = render(
      <AgentList agents={[org]} usage={usageOf({})} />,
    );

    expect(blueprintless.getByTestId("mode-general").textContent).toEqual(
      "single agent",
    );
    blueprintless.unmount();

    const unknown = render(<AgentList agents={[org]} usage={null} />);

    expect(unknown.getByTestId("mode-general").textContent).toEqual(
      "claude-code",
    );
  });

  it("the Mode cell keeps the station tag even when lines reference the station", () => {
    const station: AgentDefinition = {
      ...org,
      name: "def-validate",
      execution_mode: "station",
    };
    const { getByTestId } = render(
      <AgentList
        agents={[station]}
        usage={usageOf({
          "def-validate": [
            { blueprint: "general", node_id: "validate", inherited: true },
          ],
        })}
      />,
    );

    expect(getByTestId("mode-def-validate").textContent).toEqual("station");
  });

  it("displays the effective image and its resolution layer (org-default, repo-base, agent-override) on a repo's Agents tab", () => {
    const orgWithImage: AgentDefinition = { ...org, image: "ubuntu:22.04" };
    const projectWithImage: AgentDefinition = {
      ...project,
      image: "node:22-alpine",
    };
    const { getByText } = render(
      <AgentList
        baseImage="node:20-alpine"
        orgImages={{ general: "ubuntu:22.04", review: "ubuntu:22.04" }}
        agents={[orgWithImage, projectWithImage]}
      />,
    );

    expect(getByText("node:20-alpine")).toBeInTheDocument();
    expect(getByText("repo-base")).toBeInTheDocument();
    expect(getByText("node:22-alpine")).toBeInTheDocument();
  });

  it("labels an inherited agent's image as org-default when no repo base image is set", () => {
    const orgWithImage: AgentDefinition = { ...org, image: "ubuntu:22.04" };
    const { getByText } = render(<AgentList agents={[orgWithImage]} />);

    expect(getByText("ubuntu:22.04")).toBeInTheDocument();
    expect(getByText("org-default")).toBeInTheDocument();
  });

  it("shows general's 2 visits, cost and tokens on this repository in the Last 30 days cell", () => {
    const activity = {
      general: {
        name: "general",
        visits: 2,
        cost_usd: 0.5,
        tokens_in: 1_000,
        tokens_out: 200,
      },
    };
    const { getByTestId } = render(
      <AgentList agents={[org]} activity={activity} />,
    );

    expect(getByTestId("activity-general").textContent).toEqual(
      "2 visits · $0.50 · 1.2k tokens",
    );
  });

  it("reads No visits for review, which code-review runs and the floor did not visit on this repository", () => {
    const usage = usageOf({
      review: [
        { blueprint: "code-review", node_id: "review", inherited: false },
      ],
    });
    const { getByTestId } = render(
      <AgentList agents={[project]} usage={usage} activity={{}} />,
    );

    expect(getByTestId("activity-review").textContent).toEqual("No visits");
  });

  it("renders a dash in the Last 30 days cell when the activity is unknown", () => {
    const { getByTestId } = render(
      <AgentList agents={[org]} activity={null} />,
    );

    expect(getByTestId("activity-general").textContent).toEqual("—");
  });

  describe("with the pack's sources", () => {
    const file = {
      repo: "acme/widgets",
      path: ".lore/agents/general.md",
      commit: "9a7b72d1e0f4c5b6a7d8e9f0a1b2c3d4e5f60718",
      url: "https://github.com/acme/widgets/blob/9a7b72d/.lore/agents/general.md",
    };
    const loreSource = { layer: "lore" as const, file: null };

    it("links repository beside the model, at the file's url", () => {
      const { getByText } = render(
        <AgentList
          agents={[org]}
          sources={{
            general: {
              model: { layer: "repository", file },
              timeout_minutes: loreSource,
            },
          }}
        />,
      );
      const modelCell = getByText("claude-sonnet-4-6").closest("td");

      expect(modelCell?.querySelector("a")?.getAttribute("href")).toEqual(
        file.url,
      );
      expect(modelCell?.querySelector("a")?.textContent).toEqual("repository");
    });

    it("shows Lore beside the model and the timeout when every source is lore", () => {
      const { getByText } = render(
        <AgentList
          agents={[org]}
          sources={{
            general: { model: loreSource, timeout_minutes: loreSource },
          }}
        />,
      );

      expect([
        getByText("claude-sonnet-4-6").closest("td")?.textContent,
        getByText("30m", { exact: false }).closest("td")?.textContent,
      ]).toEqual(["claude-sonnet-4-6Lore", "30mLore"]);
    });

    it("shows organisation beside the image label", () => {
      const { getByText } = render(
        <AgentList
          baseImage="node:20-alpine"
          agents={[org]}
          sources={{
            general: { image: { layer: "organisation", file: null } },
          }}
        />,
      );

      expect(
        getByText("node:20-alpine").closest("span")?.parentElement?.textContent,
      ).toContain("organisation");
    });

    it("shows falls back to gemini-4-argon under the model, with the repository as the layer that set it", () => {
      const { getByText } = render(
        <AgentList
          agents={[{ ...org, model_fallback: "gemini-4-argon" }]}
          sources={{
            general: { model_fallback: { layer: "repository", file: null } },
          }}
        />,
      );

      expect(getByText(/falls back to/).textContent).toBe(
        "falls back to gemini-4-argonrepository",
      );
    });

    it("shows no falls back to for an agent whose model_fallback is null", () => {
      const { queryByText } = render(<AgentList agents={[org]} />);

      expect(queryByText(/falls back to/)).toBeNull();
    });

    it("lists config.env, model and prompt in that order under Where each value comes from", () => {
      const { container, getByText } = render(
        <AgentList
          agents={[org]}
          sources={{
            general: {
              prompt: { layer: "organisation-pack", file: null },
              model: loreSource,
              "config.env": { layer: "repository", file: null },
            },
          }}
        />,
      );
      const details = container.querySelector("details");

      expect(getByText("Where each value comes from").tagName).toEqual(
        "SUMMARY",
      );
      expect(
        Array.from(details?.querySelectorAll("li") ?? []).map(
          (valueRow) => valueRow.textContent,
        ),
      ).toEqual([
        "config.envrepository",
        "modelLore",
        "promptorganisation pack",
      ]);
    });

    it("shows no marks and no details for an agent with no entry in sources", () => {
      const { container, queryByText } = render(
        <AgentList agents={[org]} sources={{}} />,
      );

      expect(container.querySelector("details")).toBeNull();
      expect(queryByText("Where each value comes from")).toBeNull();
    });
  });

  it("shows no Where each value comes from without sources", () => {
    const { queryByText } = render(<AgentList agents={[org]} />);

    expect(queryByText("Where each value comes from")).toBeNull();
  });
});
