import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  giveUpAccessAfter,
  revokeCheckAccess,
} from "./upgrade-check-secrets-run.js";

const LIST = JSON.stringify([
  { namespace: "lore-api", name: "lore-gateway-token", key: "token" },
]);
const KUBE = {
  KUBERNETES_SERVICE_HOST: "10.0.0.1",
  KUBERNETES_SERVICE_PORT: "443",
};

function template(path: string): string {
  return readFileSync(
    new URL(`../../../../../${path}`, import.meta.url),
    "utf8",
  );
}

function bound(text: string): string[] {
  return [
    ...text.matchAll(/kind: RoleBinding\nmetadata:\n\s+name: (\S+)/g),
  ].map((match) => match[1]);
}

describe("revokeCheckAccess", () => {
  const base = "/apis/rbac.authorization.k8s.io/v1/namespaces";
  const LISTS = {
    ...KUBE,
    LORE_UPGRADE_CHECK_SECRETS: LIST,
    LORE_UPGRADE_CHECK_MORE_SECRETS: JSON.stringify([
      { namespace: "lore-api", name: "lore-gateway-token", key: "token" },
      { namespace: "lore-stations", name: "lore-station-token", key: "token" },
      { namespace: "lore-ui", name: "lore-db-password", key: "password" },
    ]),
    LORE_UPGRADE_CHECK_INSTALL_SECRETS: JSON.stringify([
      { namespace: "lore-floor", name: "floor-api", key: "serviceToken" },
      {
        namespace: "lore-floor",
        name: "floor-postgres",
        key: "connectionString",
      },
    ]),
  };
  const EXISTING = [
    `${base}/lore-floor/rolebindings/lore-upgrade-check-install-secrets`,
    `${base}/lore-api/rolebindings/lore-upgrade-check-secrets`,
    `${base}/lore-stations/rolebindings/lore-upgrade-check-secrets`,
    `${base}/lore-ui/rolebindings/lore-upgrade-check-secrets`,
    `${base}/lore-api/rolebindings/lore-api-upgrade-check`,
  ];

  it("removes the five RoleBindings the charts made, each list's own in that list's namespaces, and asks for no other, so a cluster that answers 403 for any other name causes no line telling a person to delete one by hand", async () => {
    const asked: string[] = [];
    const doFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const path = new URL(String(input)).pathname;

      asked.push(`${init?.method} ${path}`);

      return new Response("{}", {
        status: EXISTING.includes(path) ? 200 : 403,
      });
    }) as typeof fetch;

    expect({
      lines: await revokeCheckAccess({
        env: LISTS,
        fetch: doFetch,
        readToken: () => "sa-token",
      }),
      asked,
    }).toEqual({
      lines: [],
      asked: EXISTING.map((path) => `DELETE ${path}`),
    });
  });

  it("counts a RoleBinding that is already gone as removed", async () => {
    const gone = (async () =>
      new Response("{}", { status: 404 })) as typeof fetch;

    expect(
      await revokeCheckAccess({
        env: LISTS,
        fetch: gone,
        readToken: () => "sa-token",
      }),
    ).toEqual([]);
  });

  it("tries a refused removal a second time, and names each RoleBinding that should exist and could not be removed for a person to delete", async () => {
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
      tries: asked,
      withoutCluster: await revokeCheckAccess({
        env: { LORE_UPGRADE_CHECK_SECRETS: LIST },
        fetch: refusing,
        readToken: () => "sa-token",
      }),
    }).toEqual({
      lines: [`${kept}: RoleBinding lore-api/lore-api-upgrade-check`],
      tries: ["lore-api-upgrade-check", "lore-api-upgrade-check"],
      withoutCluster: [`${kept}: KUBERNETES_SERVICE_HOST is not set`],
    });
  });

  it("names the RoleBinding of a list it cannot read for a person to look for, and still removes the others", async () => {
    const asked: string[] = [];
    const doFetch = (async (input: string | URL | Request) => {
      asked.push(new URL(String(input)).pathname);

      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    expect({
      lines: await revokeCheckAccess({
        env: { ...LISTS, LORE_UPGRADE_CHECK_MORE_SECRETS: "not json" },
        fetch: doFetch,
        readToken: () => "sa-token",
      }),
      asked,
    }).toEqual({
      lines: [
        "the failed check could not give up its right to read Secrets, so delete its RoleBindings by hand: every RoleBinding named lore-upgrade-check-secrets, in whichever namespace",
      ],
      asked: [EXISTING[0], EXISTING[4]],
    });
  });

  it("asks for the RoleBinding names the three chart templates give, each for the list that template hands over", async () => {
    const job = template(
      "deploy/chart/charts/lore-api-helm/templates/upgrade-check-job.yaml",
    );
    const listOfSetting = (setting: string): string =>
      new RegExp(
        `name: ${setting}\\n\\s+valueFrom:\\n\\s+configMapKeyRef:\\n\\s+name: (\\S+)`,
      ).exec(job)?.[1] ?? "";
    const asked: string[] = [];
    const doFetch = (async (input: string | URL | Request) => {
      asked.push(
        new URL(String(input)).pathname.split("/").slice(-3).join("/"),
      );

      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const one = (namespace: string): string =>
      JSON.stringify([{ namespace, name: "s", key: "k" }]);

    await revokeCheckAccess({
      env: {
        ...KUBE,
        LORE_UPGRADE_CHECK_SECRETS: one("own"),
        LORE_UPGRADE_CHECK_MORE_SECRETS: one("more"),
        LORE_UPGRADE_CHECK_INSTALL_SECRETS: one("install"),
      },
      fetch: doFetch,
      readToken: () => "sa-token",
    });

    expect({
      asked,
      lists: [
        listOfSetting("LORE_UPGRADE_CHECK_MORE_SECRETS"),
        listOfSetting("LORE_UPGRADE_CHECK_INSTALL_SECRETS"),
      ],
    }).toEqual({
      asked: [
        `install/rolebindings/${bound(template("deploy/install/templates/upgrade-check-secrets.yaml"))[0]}`,
        `more/rolebindings/${bound(template("deploy/chart/templates/upgrade-check-secrets.yaml"))[0]}`,
        `own/rolebindings/${bound(job)[0]}`,
      ],
      lists: [
        bound(template("deploy/chart/templates/upgrade-check-secrets.yaml"))[0],
        bound(
          template("deploy/install/templates/upgrade-check-secrets.yaml"),
        )[0],
      ],
    });
  });

  it("gives the missing cluster host as the reason when the only list is unreadable", async () => {
    const never = (async () =>
      new Response("{}", { status: 200 })) as typeof fetch;

    expect(
      await revokeCheckAccess({
        env: { LORE_UPGRADE_CHECK_MORE_SECRETS: "not json" },
        fetch: never,
        readToken: () => "sa-token",
      }),
    ).toEqual([
      "the failed check could not give up its right to read Secrets, so delete its RoleBindings by hand: KUBERNETES_SERVICE_HOST is not set",
    ]);
  });
  it("gives no line when the chart handed over no list, even without a cluster host", async () => {
    const never = (async () =>
      new Response("{}", { status: 200 })) as typeof fetch;

    expect(
      await revokeCheckAccess({
        env: {},
        fetch: never,
        readToken: () => "sa-token",
      }),
    ).toEqual([]);
  });
});

describe("giveUpAccessAfter", () => {
  it("asks the cluster for nothing after a check that passed, and removes the check's RoleBindings after one that failed", async () => {
    const asked: string[] = [];
    const doFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      asked.push(`${init?.method} ${new URL(String(input)).pathname}`);

      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const cluster = {
      env: { ...KUBE, LORE_UPGRADE_CHECK_SECRETS: LIST },
      fetch: doFetch,
      readToken: () => "sa-token",
    };
    const passed = await giveUpAccessAfter(0, cluster);
    const afterPass = [...asked];
    const failed = await giveUpAccessAfter(1, cluster);

    expect({ passed, afterPass, failed, asked }).toEqual({
      passed: [],
      afterPass: [],
      failed: [],
      asked: [
        "DELETE /apis/rbac.authorization.k8s.io/v1/namespaces/lore-api/rolebindings/lore-api-upgrade-check",
      ],
    });
  });
});
