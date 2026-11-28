import { describe, expect, it } from "vitest";
import { reconcileRepo, type ReconcileDeps } from "./reconcile-repo.js";

type Row = {
  webhook_moved: boolean;
  ci_auth_mode: string | null;
  last_error?: string | null;
};

function scene(row: Row | null, over: Partial<ReconcileDeps> = {}) {
  const calls: string[] = [];
  const deps: ReconcileDeps = {
    readRow: async () => row,
    ensureWebhook: async () => {
      calls.push("webhook");

      return { ok: true, hookId: 1, created: false };
    },
    setVariable: async (name, value) => {
      calls.push(`variable ${name}=${value}`);
    },
    mode: () => "identity",
    recordMode: async (mode) => {
      calls.push(`record ${mode}`);
    },
    recordError: async () => {},
    ...over,
  };

  return { deps, calls };
}

describe("reconcileRepo", () => {
  it("ensures the webhook and sets LORE_CI_AUTH on an unmoved repository", async () => {
    const { deps, calls } = scene({ webhook_moved: false, ci_auth_mode: null });

    expect(await reconcileRepo(deps)).toEqual({
      webhook: "pending",
      ci_auth: "set",
      errors: [],
    });
    expect(calls).toEqual([
      "webhook",
      "variable LORE_CI_AUTH=identity",
      "record identity",
    ]);
  });

  it("does nothing on a repository already moved", async () => {
    const { deps, calls } = scene({
      webhook_moved: true,
      ci_auth_mode: "identity",
    });

    expect(await reconcileRepo(deps)).toEqual({
      webhook: "moved",
      ci_auth: "kept",
      errors: [],
    });
    expect(calls).toEqual([]);
  });

  it("runs the variable step when the webhook step fails, and reports both", async () => {
    const { deps } = scene(
      { webhook_moved: false, ci_auth_mode: null },
      {
        ensureWebhook: async () => ({
          ok: false,
          reason: "app_no_webhook_permission",
        }),
      },
    );
    const answer = await reconcileRepo(deps);

    expect({
      webhook: answer?.webhook,
      ci_auth: answer?.ci_auth,
      errorCount: answer?.errors.length,
      firstErrorNamesReason: answer?.errors[0].includes(
        "app_no_webhook_permission",
      ),
    }).toEqual({
      webhook: "failed",
      ci_auth: "set",
      errorCount: 1,
      firstErrorNamesReason: true,
    });
  });

  it("leaves ci_auth_mode unrecorded when the variable write fails", async () => {
    const { deps, calls } = scene(
      { webhook_moved: true, ci_auth_mode: null },
      {
        setVariable: async () => {
          throw new Error("403 forbidden");
        },
      },
    );
    const answer = await reconcileRepo(deps);

    expect({ answer, calls }).toEqual({
      answer: {
        webhook: "moved",
        ci_auth: "failed",
        errors: ["LORE_CI_AUTH: 403 forbidden"],
      },
      calls: [],
    });
  });

  it("answers null when the repository has no row", async () => {
    expect(await reconcileRepo(scene(null).deps)).toBeNull();
  });

  it("keeps a stations workflow, token or secret-deletion error on a clean pass, and clears its own", async () => {
    for (const kept of [
      "workflow: HttpError: Not Found",
      "token: boom",
      "secret: HttpError: Resource not accessible by integration",
    ]) {
      const written: (string | null)[] = [];
      const { deps } = scene(
        { webhook_moved: true, ci_auth_mode: "identity", last_error: kept },
        { recordError: async (e) => void written.push(e) },
      );

      await reconcileRepo(deps);
      expect(written).toEqual([]);
    }
    const written: (string | null)[] = [];
    const { deps } = scene(
      {
        webhook_moved: true,
        ci_auth_mode: "identity",
        last_error: "webhook: gone",
      },
      { recordError: async (e) => void written.push(e) },
    );

    await reconcileRepo(deps);
    expect(written).toEqual([null]);
  });
});
