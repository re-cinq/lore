// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import SecretsCard from "./SecretsCard";
import type { RepoSecrets, SecretsOutcome } from "./repo-secrets-outcome";

type KeyState = RepoSecrets["keys"][number];

const held = (key: string, state: KeyState["state"] = "set"): KeyState => ({
  key,
  state,
  error: state === "failed" ? "east: the cluster refused the change" : null,
});

function listing(
  keys: KeyState[],
  { available = true, skipped = [] as string[] } = {},
): SecretsOutcome {
  return {
    ok: true,
    skipped,
    secrets: {
      secret_name: "agent-secrets-acme-shop-c566806a55dcd4dd",
      available,
      keys,
    },
  };
}

function shown(first: SecretsOutcome, after: SecretsOutcome = first) {
  const asked: string[] = [];
  const answers = [first];
  const next = () => answers.shift() ?? after;

  render(
    <SecretsCard
      pollMs={5}
      read={async () => {
        asked.push("read");

        return next();
      }}
      save={async (key, value) => {
        asked.push(`save ${key} ${value}`);

        return after;
      }}
      remove={async (key) => {
        asked.push(`remove ${key}`);

        return after;
      }}
    />,
  );

  return asked;
}

function typeSecret(key: string, value: string) {
  fireEvent.change(screen.getByLabelText("Key"), { target: { value: key } });
  fireEvent.change(screen.getByLabelText("Value"), {
    target: { value },
  });
}

const rowTexts = () => screen.getAllByRole("row").map((row) => row.textContent);

describe("SecretsCard", () => {
  it("lists each key with its state, and no value", async () => {
    shown(
      listing([
        held("license-key", "setting"),
        held("npm-token"),
        held("old-key", "removing"),
        held("sentry-dsn", "failed"),
      ]),
      listing([]),
    );
    await screen.findByText("npm-token");

    expect(rowTexts()).toEqual([
      "KeyState",
      "license-keyOn its way to the cluster…Remove",
      "npm-tokenSetRemove",
      "old-keyBeing removed…Remove",
      "sentry-dsnFailed: east: the cluster refused the changeRemove",
    ]);
  });

  it("says no secret is set for a repository with none", async () => {
    shown(listing([]));

    expect((await screen.findByRole("status")).textContent).toBe(
      "No secret is set for this repository.",
    );
  });

  it("shows why the secrets cannot be read, and offers no fields", async () => {
    shown({
      ok: false,
      said: "Only a maintainer or an admin of this repository can see and set its secrets.",
    });
    const alert = await screen.findByRole("alert");

    expect({
      said: alert.textContent,
      fields: screen.queryAllByLabelText("Value").length,
    }).toEqual({
      said: "Only a maintainer or an admin of this repository can see and set its secrets.",
      fields: 0,
    });
  });

  it("saves the typed key and value, lists the key and empties both fields", async () => {
    const asked = shown(listing([]), listing([held("npm-token", "setting")]));

    await screen.findByLabelText("Key");
    typeSecret("npm-token", "npm_s3cret");
    fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
    await screen.findByText("On its way to the cluster…");

    expect({
      asked: asked.filter((call) => call !== "read"),
      key: (screen.getByLabelText("Key") as HTMLInputElement).value,
      value: (screen.getByLabelText("Value") as HTMLInputElement).value,
    }).toEqual({ asked: ["save npm-token npm_s3cret"], key: "", value: "" });
  });

  it("reads again while a key is on its way, until it is set", async () => {
    shown(
      listing([held("npm-token", "setting")]),
      listing([held("npm-token")]),
    );

    expect((await screen.findByText("Set")).textContent).toBe("Set");
  });

  it("names the clusters that could not take a saved secret", async () => {
    shown(listing([]), listing([held("npm-token")], { skipped: ["west"] }));
    await screen.findByLabelText("Key");
    typeSecret("npm-token", "npm_s3cret");
    fireEvent.click(screen.getByRole("button", { name: "Save secret" }));

    expect((await screen.findByText(/could not take it/)).textContent).toBe(
      "Saved npm-token. These clusters could not take it now and were told to drop the key: west.",
    );
  });

  it.each([
    { label: "a key with a space", key: "npm token", value: "x" },
    { label: "no key", key: "", value: "x" },
    { label: "no value", key: "npm-token", value: "" },
  ])("keeps Save secret disabled for $label", async ({ key, value }) => {
    shown(listing([]));
    await screen.findByLabelText("Key");
    typeSecret(key, value);

    expect(
      (screen.getByRole("button", { name: "Save secret" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("types the value into a password field with no form name, so the settings form never carries it", async () => {
    shown(listing([]));
    const value = (await screen.findByLabelText("Value")) as HTMLInputElement;

    expect({
      type: value.type,
      name: value.name,
      autoComplete: value.autocomplete,
    }).toEqual({ type: "password", name: "", autoComplete: "off" });
  });

  it("says no cluster can take a secret, and keeps Save secret disabled, when none is ready", async () => {
    shown(listing([], { available: false }));
    await screen.findByLabelText("Key");
    typeSecret("npm-token", "npm_s3cret");

    expect({
      said: screen.getByRole("alert").textContent,
      disabled: (
        screen.getByRole("button", { name: "Save secret" }) as HTMLButtonElement
      ).disabled,
    }).toEqual({
      said: "No cluster can take a secret right now. Try again in a minute.",
      disabled: true,
    });
  });

  it("removes a key only after the person confirms", async () => {
    const asked = shown(listing([held("npm-token")]), listing([]));

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove npm-token" }),
    );
    const before = asked.filter((call) => call !== "read");

    fireEvent.click(
      screen.getByRole("button", { name: "Yes, remove npm-token" }),
    );
    await waitFor(() =>
      screen.getByText("No secret is set for this repository."),
    );

    expect({ before, after: asked.filter((call) => call !== "read") }).toEqual({
      before: [],
      after: ["remove npm-token"],
    });
  });

  it("offers Remove again on a key whose confirmed removal has not finished", async () => {
    const removing = listing([
      { key: "npm-token", state: "removing", error: null },
    ]);

    shown(listing([held("npm-token")]), removing);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove npm-token" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Yes, remove npm-token" }),
    );
    await screen.findByText("Being removed…");

    expect(
      await screen.findByRole("button", { name: "Remove npm-token" }),
    ).toBeTruthy();
  });

  it("shows the reason a save was refused and keeps the key listed as it was", async () => {
    shown(listing([held("npm-token")]), {
      ok: false,
      said: "no live cluster has reported a sealing key",
    });
    await screen.findByText("npm-token");
    typeSecret("license-key", "abc");
    fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
    const alert = await screen.findByRole("alert");

    expect({ said: alert.textContent, rows: rowTexts().length }).toEqual({
      said: "no live cluster has reported a sealing key",
      rows: 2,
    });
  });
});
