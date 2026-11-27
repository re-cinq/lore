import { describe, expect, it } from "vitest";
import { attributeSharedTokenUse } from "./shared-token-use.js";

describe("shared token use attribution", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-326" })(
    "stamps a recorded use with the GitHub numeric id of the repository it named, and leaves it null for an unknown one",
    async () => {
      const updates: unknown[][] = [];
      const store = {
        query: async (sql: string, params: unknown[]) => {
          if (/^\s*select/i.test(sql)) {
            return {
              rows: params[0] === "acme/app" ? [{ github_id: "101" }] : [],
            };
          }
          updates.push(params);

          return { rows: [] };
        },
      };

      await attributeSharedTokenUse(store, 7, "acme/app");
      await attributeSharedTokenUse(store, 8, "acme/unknown");

      expect(updates).toEqual([[101, 7]]);
    },
  );
});
