import { createSign } from "node:crypto";

// What the pre-upgrade check asks GitHub about one installation of the App, whichever way the installation was found.

export function membersProblem(level: string | undefined): string[] {
  const granted = level === "read" || level === "write";

  return granted ? [] : ["installation lacks the Members (read) permission"];
}

/** Mints an installation token and lists one member of the organization with it. */
export async function probeMembers(
  doFetch: typeof fetch,
  base: string,
  jwt: string,
  { api, org }: { api: string; org: string },
): Promise<string[]> {
  const minted = await mintToken(doFetch, base, jwt);

  if (typeof minted !== "string") {
    return [`minting an installation token failed with ${minted.status}`];
  }
  const probe = await doFetch(
    `${api}/orgs/${encodeURIComponent(org)}/members?per_page=1`,
    { headers: githubHeaders(minted) },
  );

  return probe.ok
    ? []
    : [`listing members of ${org} failed with ${probe.status}`];
}

async function mintToken(
  doFetch: typeof fetch,
  base: string,
  jwt: string,
): Promise<string | { status: number }> {
  const response = await doFetch(`${base}/access_tokens`, {
    method: "POST",
    headers: githubHeaders(jwt),
  });

  if (!response.ok) {
    return { status: response.status };
  }

  return ((await response.json()) as { token: string }).token;
}

export function githubHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
  };
}

export function appJwt(appId: string, privateKey: string): string {
  const now = Math.floor(Date.now() / 1000);
  const enc = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
    iat: now - 60,
    exp: now + 540,
    iss: appId,
  })}`;
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .sign(privateKey, "base64url");

  return `${unsigned}.${signature}`;
}
