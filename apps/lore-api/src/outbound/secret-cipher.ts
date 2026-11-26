// AES-256-GCM under the deployment's 32-byte token encryption key (LORE_USER_TOKEN_ENCRYPTION_KEY), sealed as `v1:<iv>:<tag>:<ciphertext>` in base64url. The stored GitHub token pairs (specs/github-decides-repo-access FR-013) and the Utopia push keys (specs/utopia-graph-mirror FR18.2) are kept this way.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

const ALGORITHM = "aes-256-gcm";
const VERSION = "v1";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEY_BYTES = 32;
const HEX_KEY = /^[0-9a-fA-F]{64}$/;

interface SealedParts {
  iv: Buffer;
  tag: Buffer;
  encrypted: Buffer;
}

/** Seals a text with AES-256-GCM using a 32-byte key, hex or base64. */
export function sealSecret(plaintext: string, rawKey: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, parseKey(rawKey), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);

  return [
    VERSION,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

/** Opens a text sealed by sealSecret; `label` names what was sealed in the error a malformed value raises. */
export function openSecret(
  sealed: string,
  rawKey: string,
  label: string,
): string {
  const parts = sealedParts(sealed);

  enforceTrue(parts, Error, `malformed encrypted ${label}`);
  const { iv, tag, encrypted } = parts!;
  const decipher = createDecipheriv(ALGORITHM, parseKey(rawKey), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  decipher.setAuthTag(tag);

  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
    "utf8",
  );
}

/** True for a value in sealSecret's shape, so a reader tells a sealed value from one stored before it was sealed. */
export function isSealedSecret(stored: string): boolean {
  return sealedParts(stored) !== null;
}

/** True when the key decodes to the 32 bytes sealSecret and openSecret take, read the way they read it: 64 hexadecimal characters, else base64. */
export function isTokenEncryptionKey(rawKey: string): boolean {
  return decodeKey(rawKey).length === KEY_BYTES;
}

function decodeKey(rawKey: string): Buffer {
  return HEX_KEY.test(rawKey)
    ? Buffer.from(rawKey, "hex")
    : Buffer.from(rawKey, "base64");
}

function parseKey(rawKey: string): Buffer {
  const key = decodeKey(rawKey);

  enforceTrue(
    key.length === KEY_BYTES,
    Error,
    "token encryption key must decode to 32 bytes",
  );

  return key;
}

function sealedParts(sealed: string): SealedParts | null {
  const parts = sealed.split(":");

  if (parts.length !== 4 || parts[0] !== VERSION) {
    return null;
  }
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const encrypted = Buffer.from(parts[3], "base64url");

  return iv.length === IV_BYTES && tag.length === AUTH_TAG_BYTES
    ? { iv, tag, encrypted }
    : null;
}
