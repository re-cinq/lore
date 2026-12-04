// @re-cinq/lore-sdk/station: the helpers Lore's own stations use to read what an agent wrote and what a run was handed (specs/lore-sdk FR-020).

export { resultTextFromOutput, eventLine } from "./agent-output.js";
export { isAttributedLine, type AttributedLine } from "./attributed-line.js";
export {
  parsePullRequestUrl,
  type PullRequestLocation,
} from "./pull-request-url.js";
export { parseReviewVerdict } from "./review-verdict.js";
