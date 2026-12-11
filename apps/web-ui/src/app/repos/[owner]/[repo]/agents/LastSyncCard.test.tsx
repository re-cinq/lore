// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import LastSyncCard from "./LastSyncCard";
import type { RepoPack } from "@/lib/agents-api";

type Sync = NonNullable<RepoPack["sync"]>;

const sync: Sync = {
  commit: "9a7b72d1e0f4c5b6a7d8e9f0a1b2c3d4e5f60718",
  commit_url: "https://github.com/acme/widgets/commit/9a7b72d",
  applied_at: "2026-12-08T10:30:00.000Z",
  agents: [
    { name: "reviewer", source: "override", path: ".lore/agents/reviewer.md" },
    { name: "triage", source: "new", path: null },
  ],
  skills: ["lint"],
  lines: ["a", "b", "c"],
  refused_files: [],
  error: null,
  error_at: null,
};
const packOf = (patch: Partial<Sync> = {}): RepoPack => ({
  sync: { ...sync, ...patch },
  agents: [],
});

describe("LastSyncCard", () => {
  it("says the last sync could not be read when the pack is null", () => {
    const { getByText } = render(<LastSyncCard pack={null} />);

    expect(getByText("The last sync could not be read.")).toBeInTheDocument();
  });

  it("says no .lore folder was applied yet when sync is null", () => {
    const { getByText } = render(
      <LastSyncCard pack={{ sync: null, agents: [] }} />,
    );

    expect(
      getByText(
        "Lore has not applied a .lore folder from this repository yet.",
      ),
    ).toBeInTheDocument();
  });

  it("links the first 7 characters of the commit to its commit_url", () => {
    const { getByRole } = render(<LastSyncCard pack={packOf()} />);

    expect(getByRole("link", { name: "9a7b72d" })).toHaveAttribute(
      "href",
      sync.commit_url,
    );
  });

  it("reads no commit as plain text, without a link, when the commit is null", () => {
    const { getByText, queryAllByRole } = render(
      <LastSyncCard pack={packOf({ commit: null, commit_url: null })} />,
    );

    expect(getByText("no commit")).toBeInTheDocument();
    expect(queryAllByRole("link")).toHaveLength(0);
  });

  it("shows the applied time in a time element carrying applied_at", () => {
    const { container } = render(<LastSyncCard pack={packOf()} />);

    expect(container.querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-12-08T10:30:00.000Z",
    );
  });

  it("omits the time element when applied_at is null", () => {
    const { container } = render(
      <LastSyncCard pack={packOf({ applied_at: null })} />,
    );

    expect(container.querySelector("time")).toBeNull();
  });

  it("counts 2 agents, 1 skills and 3 lines from the arrays' lengths", () => {
    const { getByText } = render(<LastSyncCard pack={packOf()} />);

    expect(getByText("2 agents, 1 skills, 3 lines")).toBeInTheDocument();
  });

  it("alerts Last sync failed: with the error when sync.error is set", () => {
    const { getByRole } = render(
      <LastSyncCard pack={packOf({ error: "clone timed out" })} />,
    );

    expect(getByRole("alert").textContent).toEqual(
      "Last sync failed: clone timed out",
    );
  });

  it("shows no alert when sync.error is null", () => {
    const { queryByRole } = render(<LastSyncCard pack={packOf()} />);

    expect(queryByRole("alert")).toBeNull();
  });

  it("lists each refused file with its reason, linking the path only when it has a url", () => {
    const { getAllByRole } = render(
      <LastSyncCard
        pack={packOf({
          refused_files: [
            {
              path: ".lore/agents/bad.md",
              reason: "image needs approval",
              url: "https://github.com/acme/widgets/blob/9a7b72d/.lore/agents/bad.md",
            },
            { path: ".lore/skills/x.md", reason: "too large", url: null },
          ],
        })}
      />,
    );
    const refusedRows = getAllByRole("listitem");

    expect({
      texts: refusedRows.map((refusedRow) => refusedRow.textContent),
      hrefs: refusedRows.map((refusedRow) =>
        refusedRow.querySelector("a")?.getAttribute("href"),
      ),
    }).toEqual({
      texts: [
        expect.stringContaining(".lore/agents/bad.md"),
        expect.stringContaining(".lore/skills/x.md"),
      ],
      hrefs: [
        "https://github.com/acme/widgets/blob/9a7b72d/.lore/agents/bad.md",
        undefined,
      ],
    });
    expect(refusedRows[0].textContent).toContain("image needs approval");
    expect(refusedRows[1].textContent).toContain("too large");
  });

  it("shows no list when there are no refused files", () => {
    const { queryByRole } = render(<LastSyncCard pack={packOf()} />);

    expect(queryByRole("list")).toBeNull();
  });
});
