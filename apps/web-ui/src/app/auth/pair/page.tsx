import { SubmitButton } from "@/components/SubmitButton";
import { bearerHeaders } from "@/lib/lore-api-config";
import { sessionToken } from "@/lib/session-token";
import { confirmPairing } from "./confirm-action";

interface OpenPairing {
  code: string;
  clientKind: string;
  createdAt: string;
  expiresAt: string;
}

interface PairProps {
  searchParams: Promise<{ code?: string; done?: string }>;
}

/** The page a person opens from the link a client shows: what asked, and when, before they confirm its code (FR-417, FR-427). */
export default async function PairPage({ searchParams }: PairProps) {
  const { code, done } = await searchParams;

  if (done === "1") {
    return <p>Pairing confirmed. You can return to your client.</p>;
  }
  const pairing = code ? await lookup(code) : null;

  if (!pairing) {
    return <p>This pairing code is unknown or has expired.</p>;
  }

  return <PairingConfirmation pairing={pairing} done={done} />;
}

function PairingConfirmation({
  pairing,
  done,
}: {
  pairing: OpenPairing;
  done?: string;
}) {
  return (
    <main>
      <h1>Confirm pairing</h1>
      {done === "0" && <p role="alert">The pairing could not be confirmed.</p>}
      <PairingDetails pairing={pairing} />
      <form action={confirmPairing}>
        <input type="hidden" name="code" value={pairing.code} />
        <SubmitButton pendingLabel="Confirming…">Confirm pairing</SubmitButton>
      </form>
    </main>
  );
}

function PairingDetails({ pairing }: { pairing: OpenPairing }) {
  return (
    <dl>
      <dt>Code</dt>
      <dd>{pairing.code}</dd>
      <dt>Client</dt>
      <dd>{pairing.clientKind}</dd>
      <dt>Asked at</dt>
      <dd>
        <time dateTime={pairing.createdAt}>{pairing.createdAt}</time>
      </dd>
      <dt>Expires at</dt>
      <dd>
        <time dateTime={pairing.expiresAt}>{pairing.expiresAt}</time>
      </dd>
    </dl>
  );
}

/** The open pairing behind a code, or null when lore-api is unset, refuses, or does not know it. */
async function lookup(code: string): Promise<OpenPairing | null> {
  const apiUrl = process.env.LORE_API_URL;

  if (!apiUrl) {
    return null;
  }
  const token = await sessionToken().catch(() => null);
  const res = await fetch(
    `${apiUrl}/api/auth/pairings/${encodeURIComponent(code)}`,
    {
      headers: bearerHeaders(token ? { apiUrl, token } : null),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    },
  );

  return res.ok ? parseOpenPairing(await res.json()) : null;
}

function parseOpenPairing(body: Record<string, string>): OpenPairing {
  return {
    code: body.code,
    clientKind: body.client_kind,
    createdAt: body.created_at,
    expiresAt: body.expires_at,
  };
}
