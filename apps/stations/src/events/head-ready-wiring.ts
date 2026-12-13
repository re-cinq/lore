import { useHeadReadyReader } from "../outbound/loop-head-ready.js";
import { headReadyOf } from "../work/pr-ready-check/head-ready.js";

/** Wires the loop check's "Ready to merge" read to the sweep's judge of a pull request's head. */
export function wireHeadReady(): void {
  useHeadReadyReader(headReadyOf);
}
