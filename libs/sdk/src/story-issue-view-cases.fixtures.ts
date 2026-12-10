// The calls a station service makes on a repository's issues beyond filing and editing them: labels, state, comments and who can write.

import type { LoreClient } from "./lore-client.js";
import type { ViewCase } from "./repo-view-cases.fixtures.js";

const REPO = "/api/repos/acme/payments";
const repo = (lore: LoreClient) => lore.project("acme/payments");

export const STORY_ISSUE_VIEW_CASES: ViewCase[] = [
  [
    "issues.update replaces the labels and closes the issue",
    (lore) =>
      repo(lore).issues.update(412, {
        labels: ["ready", "bug"],
        state: "closed",
      }),
    {
      method: "PATCH",
      url: `${REPO}/issues/412`,
      body: { labels: ["ready", "bug"], state: "closed" },
    },
    { ok: true },
  ],
  [
    "issues.list asks for the issues in every state",
    (lore) => repo(lore).issues.list({ state: "all" }),
    { method: "GET", url: `${REPO}/issues?state=all` },
    { issues: [] },
  ],
  [
    "issues.addLabels adds the labels to an issue",
    (lore) => repo(lore).issues.addLabels(412, ["ready", "bug"]),
    {
      method: "POST",
      url: `${REPO}/issues/412/labels`,
      body: { labels: ["ready", "bug"] },
    },
    { ok: true },
  ],
  [
    "issues.removeLabel percent-encodes the label it removes from an issue",
    (lore) => repo(lore).issues.removeLabel(412, "needs review"),
    { method: "DELETE", url: `${REPO}/issues/412/labels/needs%20review` },
    { ok: true },
  ],
  [
    "issues.comments reads the comments of an issue",
    (lore) => repo(lore).issues.comments(412),
    { method: "GET", url: `${REPO}/issues/412/comments` },
    {
      comments: [
        {
          id: 1,
          author: { login: "ana", id: 7 },
          body: "Looks right",
          createdAt: "2026-12-04T10:00:00.000Z",
          updatedAt: "2026-12-04T10:00:00.000Z",
        },
      ],
    },
  ],
  [
    "issues.comment posts a comment on an issue",
    (lore) => repo(lore).issues.comment(412, "Approved"),
    {
      method: "POST",
      url: `${REPO}/issues/412/comments`,
      body: { body: "Approved" },
    },
    {
      id: 2,
      url: "https://github.com/acme/payments/issues/412#issuecomment-2",
    },
  ],
];
