import type { StatusTone } from "./StatusPill";

const TONE_BY_STATUS: Record<string, StatusTone> = {
  completed: "ok",
  merged: "ok",
  "pr-created": "ok",
  failed: "err",
  running: "running",
  "running-local": "running",
  review: "running",
  pending: "waiting",
  queued: "waiting",
  awaiting_approval: "waiting",
  "needs-human-help": "warn",
};

/** The pill colour for a pipeline task's status; a stopped or unknown status is grey. */
export function taskStatusTone(status: string): StatusTone {
  return TONE_BY_STATUS[status] ?? "idle";
}
