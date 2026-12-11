import { StatusPill, type StatusTone } from "@/components/StatusPill";
import { formatEnumLabel } from "@/lib/enum-label";

const TONE_BY_STATUS: Record<string, StatusTone> = {
  draft: "idle",
  open: "running",
  "checks-failing": "err",
  "changes-requested": "warn",
  approved: "ok",
  merged: "ok",
  closed: "idle",
};

/** A pull request's state as the same pill a task or run status wears; an unknown state is grey. */
export default function PRStatusBadge({ status }: { status: string | null }) {
  if (!status) {
    return null;
  }

  return (
    <StatusPill
      label={formatEnumLabel(status)}
      tone={TONE_BY_STATUS[status] ?? "idle"}
    />
  );
}
