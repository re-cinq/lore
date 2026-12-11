import { StatusPill, type StatusTone } from "./StatusPill";
import { formatEnumLabel } from "@/lib/enum-label";

const TONE_BY_STATUS: Record<string, StatusTone> = {
  completed: "ok",
  merged: "ok",
  "pr-created": "ok",
  done: "ok",
  success: "ok",
  failed: "err",
  dead: "err",
  running: "running",
  "running-local": "running",
  review: "running",
  processing: "running",
  pending: "waiting",
  queued: "waiting",
  awaiting_approval: "waiting",
  "needs-human-help": "warn",
};

/** The pill colour for a status word, whether a task's, a job run's or an event delivery's; a stopped or unknown status is grey. */
export function statusTone(status: string): StatusTone {
  return TONE_BY_STATUS[status] ?? "idle";
}

/** A status word drawn as its pill: the word in sentence case, in its tone. */
export function StatusPillFor({ status }: { status: string }) {
  return (
    <StatusPill label={formatEnumLabel(status)} tone={statusTone(status)} />
  );
}
