import type { GithubTokenPair } from "../../outbound/github-user-client.js";
import { openSecret, sealSecret } from "../../outbound/secret-cipher.js";

/** Seals a GitHub token pair with AES-256-GCM using a 32-byte key. */
export function encryptTokenPair(
  pair: GithubTokenPair,
  rawKey: string,
): string {
  return sealSecret(JSON.stringify(pair), rawKey);
}

/** Opens an encrypted GitHub token pair sealed by encryptTokenPair. */
export function decryptTokenPair(
  sealed: string,
  rawKey: string,
): GithubTokenPair {
  return JSON.parse(
    openSecret(sealed, rawKey, "token pair"),
  ) as GithubTokenPair;
}
