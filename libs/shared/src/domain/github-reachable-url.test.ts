import { describe, expect, it } from "vitest";
import { githubCanReach } from "./github-reachable-url.js";

describe("githubCanReach", () => {
  it.each([
    "http://localhost:3001",
    "http://LOCALHOST:3001",
    "http://localhost",
    "http://127.0.0.1:3001",
    "http://127.8.9.1",
    "http://[::1]:3001",
    "http://0.0.0.0:3001",
    "http://lore-api.lore-api.svc:3001",
    "http://lore-api.lore-api.svc.cluster.local",
    "ftp://lore-api.example.com",
    "lore-api.example.com",
    "not a url",
    "",
  ])("returns false for %j", (url) => {
    expect(githubCanReach(url)).toEqual(false);
  });

  it.each([
    "https://localhost.example.com",
    "https://svc.example.com",
    "https://lore-api.example.com/api/webhook/github",
    "http://lore-api.example.com",
  ])("returns true for %j", (url) => {
    expect(githubCanReach(url)).toEqual(true);
  });
});
