import { describe, expect, it } from "vitest";
import {
  revokeCheckAccess,
  runSecretCheck,
} from "./upgrade-check-secrets-run.js";
import { SECRETS_HINT } from "./upgrade-check-secrets.js";

const LIST = JSON.stringify([
  { namespace: "lore-api", name: "lore-gateway-token", key: "token" },
]);
const KUBE = {
  KUBERNETES_SERVICE_HOST: "10.0.0.1",
  KUBERNETES_SERVICE_PORT: "443",
};

function answering(status: number, held: Record<string, string> = {}) {
  const asked: { url: string; authorization: string | null }[] = [];
  const doFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    asked.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization"),
    });

    return new Response(JSON.stringify({ data: held }), { status });
  }) as typeof fetch;

  return { asked, doFetch };
}

describe("runSecretCheck", () => {
  it("asks the cluster's own API with the Job's token, and passes when the Secret holds its key", async () => {
    const { asked, doFetch } = answering(200, { token: "dG9rZW4=" });

    expect({
      problems: await runSecretCheck({
        env: { ...KUBE, LORE_UPGRADE_CHECK_SECRETS: LIST },
        fetch: doFetch,
        readToken: () => "sa-token\n",
      }),
      asked,
    }).toEqual({
      problems: [],
      asked: [
        {
          url: "https://10.0.0.1:443/api/v1/namespaces/lore-api/secrets/lore-gateway-token",
          authorization: "Bearer sa-token",
        },
      ],
    });
  });

  it("checks nothing, and asks nothing, when the chart handed over no list", async () => {
    const { asked, doFetch } = answering(200);

    expect({
      problems: await runSecretCheck({
        env: KUBE,
        fetch: doFetch,
        readToken: () => "sa-token",
      }),
      asked,
    }).toEqual({ problems: [], asked: [] });
  });

  it("fails, and does not pass in silence, when it has a list and no Kubernetes API to ask", async () => {
    const { doFetch } = answering(200);

    expect(
      await runSecretCheck({
        env: { LORE_UPGRADE_CHECK_SECRETS: LIST },
        fetch: doFetch,
        readToken: () => "sa-token",
      }),
    ).toEqual([
      "the required Secrets could not be checked: KUBERNETES_SERVICE_HOST is not set",
      SECRETS_HINT,
    ]);
  });

  it("fails when the Job's service account token cannot be read", async () => {
    const { doFetch } = answering(200);

    expect(
      await runSecretCheck({
        env: { ...KUBE, LORE_UPGRADE_CHECK_SECRETS: LIST },
        fetch: doFetch,
        readToken: () => {
          throw new Error("ENOENT: no such file");
        },
      }),
    ).toEqual([
      "the required Secrets could not be checked: the Job's service account token could not be read (ENOENT: no such file)",
      SECRETS_HINT,
    ]);
  });

  it("reports a list it cannot read, and still fails", async () => {
    const { doFetch } = answering(200);

    expect(
      await runSecretCheck({
        env: { ...KUBE, LORE_UPGRADE_CHECK_MORE_SECRETS: "not json" },
        fetch: doFetch,
        readToken: () => "sa-token",
      }),
    ).toEqual([
      "LORE_UPGRADE_CHECK_MORE_SECRETS is not a list of Secrets to check",
    ]);
  });

  it("names the missing Secret when the API answers 404", async () => {
    const { doFetch } = answering(404);

    expect(
      await runSecretCheck({
        env: { ...KUBE, LORE_UPGRADE_CHECK_SECRETS: LIST },
        fetch: doFetch,
        readToken: () => "sa-token",
      }),
    ).toEqual([
      "Secret lore-api/lore-gateway-token is missing (key token)",
      SECRETS_HINT,
    ]);
  });

  it("puts an IPv6 address of the cluster's API in brackets", async () => {
    const { asked, doFetch } = answering(200, { token: "dG9rZW4=" });

    await runSecretCheck({
      env: {
        KUBERNETES_SERVICE_HOST: "fd00::1",
        KUBERNETES_SERVICE_PORT: "443",
        LORE_UPGRADE_CHECK_SECRETS: LIST,
      },
      fetch: doFetch,
      readToken: () => "sa-token",
    });

    expect(asked.map((request) => request.url)).toEqual([
      "https://[fd00::1]:443/api/v1/namespaces/lore-api/secrets/lore-gateway-token",
    ]);
  });

  it("still checks the lists it can read when another list cannot be read, and reports both", async () => {
    const { doFetch } = answering(404);

    expect(
      await runSecretCheck({
        env: {
          ...KUBE,
          LORE_UPGRADE_CHECK_SECRETS: LIST,
          LORE_UPGRADE_CHECK_MORE_SECRETS: "not json",
        },
        fetch: doFetch,
        readToken: () => "sa-token",
      }),
    ).toEqual([
      "LORE_UPGRADE_CHECK_MORE_SECRETS is not a list of Secrets to check",
      "Secret lore-api/lore-gateway-token is missing (key token)",
      SECRETS_HINT,
    ]);
  });
});

describe("revokeCheckAccess", () => {
  it("deletes the check's own RoleBindings in every namespace it reads a Secret from, its own namespace's last, and nothing else", async () => {
    const deleted: string[] = [];
    const doFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      deleted.push(`${init?.method} ${new URL(String(input)).pathname}`);

      return new Response("{}", { status: deleted.length === 1 ? 404 : 200 });
    }) as typeof fetch;

    const kept = await revokeCheckAccess({
      env: {
        ...KUBE,
        LORE_UPGRADE_CHECK_SECRETS: LIST,
        LORE_UPGRADE_CHECK_MORE_SECRETS: JSON.stringify([
          { namespace: "lore-ui", name: "lore-db-password", key: "password" },
        ]),
      },
      fetch: doFetch,
      readToken: () => "sa-token",
    });

    const base = "/apis/rbac.authorization.k8s.io/v1/namespaces";

    expect(kept).toEqual([]);
    expect(deleted).toEqual([
      `DELETE ${base}/lore-api/rolebindings/lore-upgrade-check-install-secrets`,
      `DELETE ${base}/lore-ui/rolebindings/lore-upgrade-check-install-secrets`,
      `DELETE ${base}/lore-api/rolebindings/lore-upgrade-check-secrets`,
      `DELETE ${base}/lore-ui/rolebindings/lore-upgrade-check-secrets`,
      `DELETE ${base}/lore-api/rolebindings/lore-api-upgrade-check`,
      `DELETE ${base}/lore-ui/rolebindings/lore-api-upgrade-check`,
    ]);
  });

  it("tries a refused removal a second time, and names each RoleBinding it could not remove for a person to delete", async () => {
    const asked: string[] = [];
    const refusing = (async (input: string | URL | Request) => {
      asked.push(new URL(String(input)).pathname.split("/").pop() ?? "");

      return new Response("{}", { status: 403 });
    }) as typeof fetch;
    const kept =
      "the failed check could not give up its right to read Secrets, so delete its RoleBindings by hand";

    expect({
      lines: await revokeCheckAccess({
        env: { ...KUBE, LORE_UPGRADE_CHECK_SECRETS: LIST },
        fetch: refusing,
        readToken: () => "sa-token",
      }),
      tries: asked.length,
      withoutCluster: await revokeCheckAccess({
        env: { LORE_UPGRADE_CHECK_SECRETS: LIST },
        fetch: refusing,
        readToken: () => "sa-token",
      }),
    }).toEqual({
      lines: [
        `${kept}: RoleBinding lore-api/lore-upgrade-check-install-secrets`,
        `${kept}: RoleBinding lore-api/lore-upgrade-check-secrets`,
        `${kept}: RoleBinding lore-api/lore-api-upgrade-check`,
      ],
      tries: 6,
      withoutCluster: [`${kept}: KUBERNETES_SERVICE_HOST is not set`],
    });
  });
});
