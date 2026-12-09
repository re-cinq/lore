import { describe, expect, it } from "vitest";
import { ownLoginReader } from "./lore-own-login.js";

function scene(given: {
  app?: string;
  token?: string;
  answers?: (() => Promise<string>)[];
}) {
  const asked: string[] = [];
  const answers = [...(given.answers ?? [])];
  const login = ownLoginReader({
    appLogin: async () => given.app,
    token: () => given.token,
    tokenLogin: (token) => {
      asked.push(`GET /user as ${token}`);

      return (answers.shift() ?? (() => Promise.resolve("lore-svc")))();
    },
  });

  return { login, asked };
}

describe("ownLoginReader", () => {
  it("answers the App's login where Lore runs as an App, and never asks who the token is", async () => {
    const { login, asked } = scene({ app: "lore-app[bot]", token: "ghp_1" });

    expect({ login: await login(), asked }).toEqual({
      login: "lore-app[bot]",
      asked: [],
    });
  });

  it("answers the login of the token Lore runs on where there is no App, and asks GitHub once for two reads", async () => {
    const { login, asked } = scene({ token: "ghp_1" });

    expect([await login(), await login(), asked]).toEqual([
      "lore-svc",
      "lore-svc",
      ["GET /user as ghp_1"],
    ]);
  });

  it("answers no login when GitHub does not say who the token is, and asks again on the next read", async () => {
    const { login, asked } = scene({
      token: "ghp_1",
      answers: [() => Promise.reject(new Error("GitHub 502"))],
    });

    expect([await login(), await login(), asked.length]).toEqual([
      undefined,
      "lore-svc",
      2,
    ]);
  });

  it("answers no login, asking nothing, where Lore has neither an App nor a token", async () => {
    const { login, asked } = scene({});

    expect({ login: await login(), asked }).toEqual({
      login: undefined,
      asked: [],
    });
  });
});
