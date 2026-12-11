import { describe, it, expect } from "vitest";
import type {
  AgentDefinitionBody,
  DefinitionRowView,
} from "@re-cinq/floor-client";
import { FloorAgentDefs } from "./agent-defs-floor.js";
import { InMemoryAgentDefinitions } from "./agent-defs-floor.fixture.js";

class ModelDroppingAgentDefinitions extends InMemoryAgentDefinitions {
  protected override stored(
    id: string,
    hash: string,
    body: AgentDefinitionBody,
  ): DefinitionRowView<AgentDefinitionBody> {
    const { model: _dropped, ...settings } = body.settings;

    return super.stored(id, hash, { ...body, settings });
  }
}

const LOOP_TDD: AgentDefinitionBody = {
  settings: {
    model: "claude-opus-4-7",
    prompt: "Make the test pass.",
    image: "ghcr.io/re-cinq/agent:1",
    timeoutMinutes: 60,
    config: { skills: ["lore-context"], test_policy: "scoped" },
  },
};

async function floorWith(
  bodies: Record<string, AgentDefinitionBody>,
  floor = new InMemoryAgentDefinitions(),
) {
  await Promise.all(
    Object.entries(bodies).map(([id, body]) => floor.put(id, body)),
  );

  return { floor, defs: new FloorAgentDefs(floor) };
}

const ottoVariant: AgentDefinitionBody = {
  ...LOOP_TDD,
  variants: {
    "github.com/re-cinq/otto": {
      model: "gemini-3.1-pro",
      config: { test_policy: "none" },
    },
  },
};

describe("FloorAgentDefs", () => {
  it("resolves loop-tdd for re-cinq/lore from the floor settings with no project", async () => {
    const { defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    expect(await defs.resolve("re-cinq/lore", "loop-tdd")).toEqual({
      name: "loop-tdd",
      model: "claude-opus-4-7",
      timeout_minutes: 60,
      prompt: "Make the test pass.",
      image: "ghcr.io/re-cinq/agent:1",
      execution_mode: "claude-code",
      review_required: false,
      project_id: null,
      config: { skills: ["lore-context"], test_policy: "scoped" },
    });
  });

  it("resolves loop-tdd for Re-Cinq/Otto with the github.com/re-cinq/otto variant's model gemini-3.1-pro and test_policy none", async () => {
    const { defs } = await floorWith({ "loop-tdd": ottoVariant });

    expect(await defs.resolve("Re-Cinq/Otto", "loop-tdd")).toMatchObject({
      model: "gemini-3.1-pro",
      prompt: "Make the test pass.",
      project_id: "github.com/re-cinq/otto",
      config: { skills: ["lore-context"], test_policy: "none" },
    });
  });

  it("resolves null for a name the floor does not hold", async () => {
    const { defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    expect(await defs.resolve("re-cinq/lore", "missing")).toBeNull();
  });

  it("lists loop-tdd and code-review for re-cinq/otto sorted by name, loop-tdd on the variant's model", async () => {
    const { defs } = await floorWith({
      "loop-tdd": ottoVariant,
      "code-review": LOOP_TDD,
    });
    const listed = await defs.list("re-cinq/otto");

    expect(listed.map((def) => [def.name, def.model])).toEqual([
      ["code-review", "claude-opus-4-7"],
      ["loop-tdd", "gemini-3.1-pro"],
    ]);
  });

  it("updates loop-tdd for re-cinq/otto by putting a github.com/re-cinq/otto variant holding timeout 90, leaving the settings as they were", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    await defs.update("re-cinq/otto", "loop-tdd", { timeout_minutes: 90 });

    expect((await floor.get("loop-tdd"))?.body).toEqual({
      ...LOOP_TDD,
      variants: { "github.com/re-cinq/otto": { timeoutMinutes: 90 } },
    });
  });

  it("patches the existing github.com/re-cinq/otto variant under its own key when Re-Cinq/Otto sets the image", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    const updated = await defs.update("Re-Cinq/Otto", "loop-tdd", {
      image: "ghcr.io/re-cinq/agent:2",
    });

    expect({
      variants: (await floor.get("loop-tdd"))?.body.variants,
      image: updated.image,
    }).toEqual({
      variants: {
        "github.com/re-cinq/otto": {
          model: "gemini-3.1-pro",
          image: "ghcr.io/re-cinq/agent:2",
          config: { test_policy: "none" },
        },
      },
      image: "ghcr.io/re-cinq/agent:2",
    });
  });

  it("clears the otto variant's model when patched to null, removing the then empty variant", async () => {
    const { floor, defs } = await floorWith({
      "loop-tdd": {
        ...LOOP_TDD,
        variants: { "re-cinq/otto": { model: "gemini-3.1-pro" } },
      },
    });

    const updated = await defs.update("re-cinq/otto", "loop-tdd", {
      model: null,
    });

    expect({
      body: (await floor.get("loop-tdd"))?.body,
      model: updated.model,
      project: updated.project_id,
    }).toEqual({ body: LOOP_TDD, model: "claude-opus-4-7", project: null });
  });

  it("sets pod_resources limits memory 4Gi inside the otto variant's config", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });
    const podResources = { limits: { memory: "4Gi" } };

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      {
        podResources,
        inheritedConfig: null,
      },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({ test_policy: "none", pod_resources: podResources });
  });

  it("sets the search MCP server inside the otto variant's config, keeping test_policy", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });
    const mcpServers = [
      { name: "search", transport: "http", url: "https://search.test/mcp" },
    ];

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      { mcpServers, inheritedConfig: null },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({ test_policy: "none", mcp_servers: mcpServers });
  });

  it("sets the skills cli-design inside the otto variant's config, keeping test_policy", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      { skills: ["cli-design"], inheritedConfig: null },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({ test_policy: "none", skills: ["cli-design"] });
  });

  it("removes the org default's skills lore-context when the write is null, keeping test_policy", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    await defs.updateOrg(
      "loop-tdd",
      {},
      { skills: null, inheritedConfig: null },
    );

    expect((await floor.get("loop-tdd"))?.body.settings.config).toEqual({
      test_policy: "scoped",
    });
  });

  it("keeps the org default's skills lore-context when the write names only mcp_servers", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    await defs.updateOrg(
      "loop-tdd",
      {},
      { mcpServers: null, inheritedConfig: null },
    );

    expect((await floor.get("loop-tdd"))?.body.settings.config).toEqual({
      skills: ["lore-context"],
      test_policy: "scoped",
    });
  });

  it("sets skills_source https://skills.test with the skills cli-design when no layer has one", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      {
        skills: ["cli-design"],
        skillsSource: "https://skills.test",
        inheritedConfig: null,
      },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({
      test_policy: "none",
      skills: ["cli-design"],
      skills_source: "https://skills.test",
    });
  });

  it("keeps the org's skills_source https://org.skills when otto adds cli-design", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      {
        skills: ["cli-design"],
        skillsSource: "https://skills.test",
        inheritedConfig: { skills_source: "https://org.skills" },
      },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({ test_policy: "none", skills: ["cli-design"] });
  });

  it("writes no skills_source when otto's skills are the empty list", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      {
        skills: [],
        skillsSource: "https://skills.test",
        inheritedConfig: null,
      },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({ test_policy: "none", skills: [] });
  });

  it("stores https://skills.test/verbatim on the org default when adjusting turns off", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    await defs.updateOrg(
      "loop-tdd",
      {},
      {
        adjustSkillModels: false,
        skillsSource: "https://skills.test",
        inheritedConfig: null,
      },
    );

    expect((await floor.get("loop-tdd"))?.body.settings.config).toEqual({
      skills: ["lore-context"],
      test_policy: "scoped",
      skills_source: "https://skills.test/verbatim",
    });
  });

  it("stores https://org.skills on otto's variant when adjusting turns on over an org default of https://org.skills/verbatim", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      {
        adjustSkillModels: true,
        inheritedConfig: { skills_source: "https://org.skills/verbatim" },
      },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({ test_policy: "none", skills_source: "https://org.skills" });
  });

  it("leaves skills_source https://org.skills/verbatim alone when the write names no adjusting", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.update(
      "re-cinq/otto",
      "loop-tdd",
      {},
      {
        skills: ["cli-design"],
        inheritedConfig: { skills_source: "https://org.skills/verbatim" },
      },
    );

    expect(
      (await floor.get("loop-tdd"))?.body.variants?.["github.com/re-cinq/otto"]
        .config,
    ).toEqual({ test_policy: "none", skills: ["cli-design"] });
  });

  it("creates a github.com/re-cinq/lore variant of loop-tdd with model claude-sonnet-4-6", async () => {
    const { defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    const created = await defs.create("re-cinq/lore", {
      name: "loop-tdd",
      model: "claude-sonnet-4-6",
      timeout_minutes: null,
      prompt: null,
      image: null,
      execution_mode: "claude-code",
      review_required: false,
      config: null,
    });

    expect(created).toMatchObject({
      model: "claude-sonnet-4-6",
      prompt: "Make the test pass.",
      project_id: "github.com/re-cinq/lore",
    });
  });

  it("deletes the re-cinq/otto variant of loop-tdd, leaving the settings", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.delete("RE-CINQ/otto", "loop-tdd");

    expect((await floor.get("loop-tdd"))?.body).toEqual(LOOP_TDD);
  });

  it("writes the org model claude-sonnet-4-6 into the settings and keeps the otto variant", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.updateOrg("loop-tdd", { model: "claude-sonnet-4-6" });

    expect((await floor.get("loop-tdd"))?.body).toEqual({
      ...ottoVariant,
      settings: { ...LOOP_TDD.settings, model: "claude-sonnet-4-6" },
    });
  });

  it("refuses an org write that clears the prompt loop-tdd cannot run without", async () => {
    const { defs } = await floorWith({ "loop-tdd": LOOP_TDD });

    await expect(defs.updateOrg("loop-tdd", { prompt: null })).rejects.toThrow(
      new Error("agent definition loop-tdd cannot clear prompt on the floor"),
    );
  });

  it("throws when the floor reads loop-tdd back without the model it was given", async () => {
    const { defs } = await floorWith(
      { "loop-tdd": LOOP_TDD },
      new ModelDroppingAgentDefinitions(),
    );

    await expect(
      defs.updateOrg("loop-tdd", { model: "claude-sonnet-4-6" }),
    ).rejects.toThrow(
      new Error(
        "the floor read agent definition loop-tdd back as something other than what was put",
      ),
    );
  });
});

describe("FloorAgentDefs.renameRepo", () => {
  it("moves loop-tdd's variant from re-cinq/otto to re-cinq/otto2 and answers loop-tdd", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    const moved = await defs.renameRepo("re-cinq/otto", "re-cinq/otto2");
    const stored = await floor.get("loop-tdd");

    expect({ moved, variants: stored?.body.variants }).toEqual({
      moved: ["loop-tdd"],
      variants: {
        "github.com/re-cinq/otto2": {
          model: "gemini-3.1-pro",
          config: { test_policy: "none" },
        },
      },
    });
  });

  it("leaves code-review, which has no re-cinq/otto variant, at its one version", async () => {
    const { floor, defs } = await floorWith({ "code-review": LOOP_TDD });

    const moved = await defs.renameRepo("re-cinq/otto", "re-cinq/otto2");

    expect({
      moved,
      versions: (await floor.versions("code-review")).length,
    }).toEqual({ moved: [], versions: 1 });
  });

  it("keeps both variants of loop-tdd when re-cinq/otto2 already has one", async () => {
    const both: AgentDefinitionBody = {
      ...ottoVariant,
      variants: {
        ...ottoVariant.variants,
        "github.com/re-cinq/otto2": { model: "claude-sonnet-4-6" },
      },
    };
    const { floor, defs } = await floorWith({ "loop-tdd": both });

    const moved = await defs.renameRepo("re-cinq/otto", "re-cinq/otto2");
    const stored = await floor.get("loop-tdd");

    expect({ moved, variants: stored?.body.variants }).toEqual({
      moved: [],
      variants: both.variants,
    });
  });
});

describe("variantOf", () => {
  it("answers null for re-cinq/lore when only re-cinq/otto has a variant", async () => {
    const { defs } = await floorWith({ "loop-tdd": ottoVariant });

    expect(await defs.variantOf("re-cinq/lore", "loop-tdd")).toBeNull();
  });

  it("answers the github.com/re-cinq/otto variant for Re-Cinq/Otto", async () => {
    const { defs } = await floorWith({ "loop-tdd": ottoVariant });

    expect(await defs.variantOf("Re-Cinq/Otto", "loop-tdd")).toEqual({
      model: "gemini-3.1-pro",
      config: { test_policy: "none" },
    });
  });

  it("answers null for the agent ghost the floor does not hold", async () => {
    const { defs } = await floorWith({ "loop-tdd": ottoVariant });

    expect(await defs.variantOf("re-cinq/otto", "ghost")).toBeNull();
  });
});

describe("replaceVariant", () => {
  it("leaves re-cinq/lore with model claude-sonnet-5-5 alone, dropping its timeoutMinutes 90, and keeps re-cinq/other's variant", async () => {
    const reviewed: AgentDefinitionBody = {
      ...LOOP_TDD,
      variants: {
        "github.com/re-cinq/lore": {
          model: "claude-opus-5-5",
          timeoutMinutes: 90,
        },
        "github.com/re-cinq/other": { model: "gemini-4-carbon" },
      },
    };
    const { floor, defs } = await floorWith({ "code-review": reviewed });

    await defs.replaceVariant("re-cinq/lore", "code-review", {
      model: "claude-sonnet-5-5",
    });

    expect({
      body: (await floor.get("code-review"))?.body,
      variant: await defs.variantOf("re-cinq/lore", "code-review"),
    }).toEqual({
      body: {
        ...reviewed,
        variants: {
          "github.com/re-cinq/lore": { model: "claude-sonnet-5-5" },
          "github.com/re-cinq/other": { model: "gemini-4-carbon" },
        },
      },
      variant: { model: "claude-sonnet-5-5" },
    });
  });

  it("stores the body as the settings alone when the empty variant replaces re-cinq/otto's only variant", async () => {
    const { floor, defs } = await floorWith({ "loop-tdd": ottoVariant });

    await defs.replaceVariant("re-cinq/otto", "loop-tdd", {});

    expect((await floor.get("loop-tdd"))?.body).toEqual({
      settings: LOOP_TDD.settings,
    });
  });

  it("rejects for the agent ghost the floor does not hold, putting no version", async () => {
    const { floor, defs } = await floorWith({});

    await expect(
      defs.replaceVariant("re-cinq/otto", "ghost", { model: "gemini-3.1-pro" }),
    ).rejects.toThrow(new Error("the floor holds no agent definition ghost"));
    expect(await floor.versions("ghost")).toEqual([]);
  });
});

describe("FloorAgentDefs on host ghe.example.com", () => {
  it("keys a new variant ghe.example.com/re-cinq/otto", async () => {
    const floor = new InMemoryAgentDefinitions();

    await floor.put("loop-tdd", LOOP_TDD);
    const defs = new FloorAgentDefs(floor, "ghe.example.com");

    await defs.update("re-cinq/otto", "loop-tdd", { model: "gemini-3.1-pro" });

    expect(
      Object.keys((await floor.get("loop-tdd"))?.body.variants ?? {}),
    ).toEqual(["ghe.example.com/re-cinq/otto"]);
  });
});

describe("FloorAgentDefs.layers", () => {
  const acmeVariant: AgentDefinitionBody = {
    ...LOOP_TDD,
    variants: { "github.com/acme/widgets": { model: "gemini-3.1-pro" } },
  };

  it("lists code-review without a variant and loop-tdd with its variant for acme/widgets, sorted by name", async () => {
    const { defs } = await floorWith({
      "loop-tdd": acmeVariant,
      "code-review": LOOP_TDD,
    });

    expect(await defs.layers("acme/widgets")).toEqual([
      { name: "code-review", settings: LOOP_TDD.settings, variant: null },
      {
        name: "loop-tdd",
        settings: LOOP_TDD.settings,
        variant: { model: "gemini-3.1-pro" },
      },
    ]);
  });

  it("returns a null variant for acme/widgets when only github.com/re-cinq/otto has one", async () => {
    const { defs } = await floorWith({ "loop-tdd": ottoVariant });

    expect(await defs.layers("acme/widgets")).toEqual([
      { name: "loop-tdd", settings: LOOP_TDD.settings, variant: null },
    ]);
  });

  it("finds the github.com/acme/widgets variant for Acme/Widgets", async () => {
    const { defs } = await floorWith({ "loop-tdd": acmeVariant });

    expect(await defs.layers("Acme/Widgets")).toEqual([
      {
        name: "loop-tdd",
        settings: LOOP_TDD.settings,
        variant: { model: "gemini-3.1-pro" },
      },
    ]);
  });
});
