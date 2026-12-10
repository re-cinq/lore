import { formatRelativeTime } from "@/lib/assembly-run-presenter";
import FactSeparator from "./FactSeparator";

export interface WebhookFactProps {
  lastWebhookAt: string | null;
  deliveriesHref: string;
  now: Date;
}

/** When GitHub last sent a webhook for the repo, with the way to its recent deliveries. */
export default function WebhookFact({
  lastWebhookAt,
  deliveriesHref,
  now,
}: WebhookFactProps) {
  const lastSeen = lastWebhookAt
    ? `Last webhook from GitHub: ${formatRelativeTime(lastWebhookAt, now.getTime())}`
    : "No webhook from GitHub yet";

  return (
    <>
      <span>{lastSeen}</span>
      <FactSeparator />
      <a href={deliveriesHref} target="_blank" rel="noreferrer">
        recent deliveries
      </a>
    </>
  );
}
