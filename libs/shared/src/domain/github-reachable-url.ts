const PRIVATE_HOST_SUFFIXES = [".svc", ".cluster.local"];
const LOOPBACK_HOSTS = ["localhost", "[::1]", "0.0.0.0"];
const WEB_PROTOCOLS = ["http:", "https:"];

/** Whether GitHub, on the public internet, could deliver a webhook to this URL. */
export function githubCanReach(url: string): boolean {
  if (!URL.canParse(url)) {
    return false;
  }

  const { protocol, hostname } = new URL(url);

  return (
    WEB_PROTOCOLS.includes(protocol) &&
    !LOOPBACK_HOSTS.includes(hostname) &&
    !hostname.startsWith("127.") &&
    !PRIVATE_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  );
}
