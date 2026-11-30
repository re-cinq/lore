import { describe, it, expect } from "vitest";
import { classifyError, isPermanentFailure } from "./error-classify.js";

describe("error-classify transient infra classification", () => {
  it("classifies CreateContainerConfigError and BackoffLimitExceeded as non-permanent infra failures", () => {
    const containerConfig = classifyError(
      'CreateContainerConfigError: secret "lore-secrets" not found',
    );
    const backoffLimit = classifyError(
      "BackoffLimitExceeded: Job has reached the specified backoff limit",
    );

    expect(containerConfig.category).toBe("infra");
    expect(backoffLimit.category).toBe("infra");
    expect(isPermanentFailure(containerConfig.category)).toBe(false);
  });

  it("does not classify validation or permission failures as infra and keeps permission failures permanent", () => {
    const validation = classifyError("Validation failed: invalid schema");
    const permission = classifyError("403 Forbidden");

    expect(validation.category).toBe("unknown");
    expect(permission.category).toBe("github-permission");
    expect(isPermanentFailure(permission.category)).toBe(true);
  });

  it("keeps a permanent failure permanent when its message also carries CreateContainerConfigError", () => {
    const badCredential = classifyError(
      "CreateContainerConfigError: 401 Bad credentials",
    );
    const missingSettings = classifyError(
      "CreateContainerConfigError; Error: Settings file not found: /agent/.claude/settings.json",
    );

    expect({
      category: badCredential.category,
      permanent: isPermanentFailure(badCredential.category),
    }).toEqual({
      category: "auth",
      permanent: true,
    });
    expect({
      category: missingSettings.category,
      permanent: isPermanentFailure(missingSettings.category),
    }).toEqual({
      category: "agent-settings-missing",
      permanent: true,
    });
  });
});
