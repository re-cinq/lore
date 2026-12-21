// The page a person sees before a client of the MCP gateway may send them to GitHub (ADR-057 section 5). It names the client, where the client takes the code, and the install it opens, and asks once. Every value is escaped; the page loads nothing and cannot be framed.

export const CONSENT_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export interface ConsentFacts {
  clientName: string;
  redirectUri: string;
  install: string;
  requestId: string;
}

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#111}
dl{display:grid;grid-template-columns:auto 1fr;gap:.25rem 1rem}dt{color:#555}dd{margin:0;word-break:break-all}
form{display:flex;gap:1rem;margin-top:2rem}button{font:inherit;padding:.5rem 1.25rem;border-radius:.375rem;border:1px solid #111;background:#fff;cursor:pointer}
button[value=approve]{background:#111;color:#fff}`;

/** The consent page for one authorization request. */
export function consentPage(facts: ConsentFacts): string {
  const name = escapeHtml(facts.clientName);

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Connect ${name} to Lore</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>${STYLE}</style></head>
<body><h1>Connect ${name} to Lore?</h1>
<p>${name} asks to use Lore as you. It can do everything you can do in Lore's web UI. You sign in with GitHub next.</p>
<dl><dt>Lore</dt><dd>${escapeHtml(facts.install)}</dd><dt>Returns to</dt><dd>${escapeHtml(facts.redirectUri)}</dd></dl>
<p>Only allow this if you started the connection yourself, in Claude or another app you trust.</p>
<form method="post" action="/api/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(facts.requestId)}">
<button type="submit" name="decision" value="approve">Allow</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form></body></html>`;
}

/** A page that says why the sign-in stopped, for a fault Lore cannot send back to the client. */
export function errorPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Lore sign-in</title><style>${STYLE}</style></head>
<body><h1>This sign-in cannot go on</h1><p>${escapeHtml(message)}</p>
<p>Start the connection again from your app.</p></body></html>`;
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}
