// Every view call of the SDK, with the request it sends and an answer lore-api gives it: the cases the client is tested with against a stub and against the fake Lore.

import { GIT_VIEW_CASES } from "./git-view-cases.fixtures.js";
import { ORG_VIEW_CASES } from "./org-view-cases.fixtures.js";
import { REPO_VIEW_CASES } from "./repo-view-cases.fixtures.js";
import { STORY_ISSUE_VIEW_CASES } from "./story-issue-view-cases.fixtures.js";

export const VIEW_CASES = [
  ...REPO_VIEW_CASES,
  ...STORY_ISSUE_VIEW_CASES,
  ...GIT_VIEW_CASES,
  ...ORG_VIEW_CASES,
];
