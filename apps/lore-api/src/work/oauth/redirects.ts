// The addresses a client of the MCP gateway's sign-in may return to (ADR-057 section 4): claude.ai's callback exactly, and a loopback /callback on any port, as Claude Code listens on one it picks.

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** Whether a client may register this redirect address. */
export function redirectUriAllowed(uri: string): boolean {
  return uri === CLAUDE_CALLBACK || isLoopbackCallback(uri);
}

function isLoopbackCallback(uri: string): boolean {
  const url = URL.parse(uri);

  return url !== null && plainLoopback(url) && url.pathname === "/callback";
}

function plainLoopback(url: URL): boolean {
  return (
    url.protocol === "http:" &&
    LOOPBACK_HOSTS.has(url.hostname) &&
    !url.username &&
    !url.search &&
    !url.hash
  );
}

/** Whether the redirect an authorization request names is one the client registered: exactly, or as the same loopback /callback on another port (RFC 8252 section 7.3). */
export function redirectMatches(
  registered: string[],
  requested: string,
): boolean {
  return registered.some(
    (uri) =>
      uri === requested ||
      (isLoopbackCallback(uri) &&
        isLoopbackCallback(requested) &&
        withoutPort(uri) === withoutPort(requested)),
  );
}

function withoutPort(uri: string): string {
  const url = new URL(uri);

  return `${url.protocol}//${url.hostname}${url.pathname}`;
}
