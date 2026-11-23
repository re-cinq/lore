// Tells a refresh request that never reached GitHub from one that may have (FR-227).

const NEVER_CONNECTED = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

/** The request never reached GitHub: the connection could not be opened (FR-227). */
export function connectionNeverOpened(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;

  return error instanceof TypeError && NEVER_CONNECTED.has(String(cause?.code));
}
