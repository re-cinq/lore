import { enforceTrue } from "../../../lib/enforce.js";
// One setting's value as the JSON a write stores, so no adapter writes a value JSON cannot hold: `jsonb_set` given SQL NULL would null the whole settings column (specs/utopia-graph-mirror FR22.1).

/** The value's JSON; throws, before anything is written, for a value that serializes to nothing, such as `undefined` or a function. */
export function settingJson(repo: string, key: string, value: unknown): string {
  const json: unknown = JSON.stringify(value);

  enforceTrue(
    typeof json === "string",
    Error,
    `${repo}: the setting ${key} holds no JSON value; nothing was written`,
  );

  return json;
}
