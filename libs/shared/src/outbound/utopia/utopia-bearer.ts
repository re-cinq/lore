// The bearer a Utopia request carries, checked before it is sent, so that no error, log line or answer can carry any part of it.

import { enforceTrue } from "../../lib/enforce.js";

const VISIBLE_ASCII = /^[\x21-\x7e]+$/;

/** Refused with a fixed message before any request: fetch would reject such a value, or send it re-encoded, and its error would name it. */
export function enforceBearer(token: string): void {
  enforceTrue(
    VISIBLE_ASCII.test(token),
    Error,
    "the Utopia token is not a valid bearer: it must be visible ASCII characters only",
  );
}
